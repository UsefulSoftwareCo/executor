package main

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func proxied(t *testing.T, limit time.Duration) (string, <-chan string) {
	t.Helper()
	received := make(chan string, 1)
	socket := filepath.Join(t.TempDir(), "product.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	product := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, readErr := io.ReadAll(r.Body)
		if readErr != nil {
			return
		}
		received <- string(body)
		w.WriteHeader(http.StatusOK)
		w.(http.Flusher).Flush()
		time.Sleep(2 * limit)
		io.WriteString(w, "done")
	})}
	go product.Serve(listener)
	t.Cleanup(func() { product.Close() })
	server := httptest.NewServer(fullDuplex(pausedUploads(compressedHandler(productProxy(socket, workerdIdleTimeout)), limit)))
	t.Cleanup(server.Close)
	return strings.TrimPrefix(server.URL, "http://"), received
}

func TestPausedUploadIsAnswered(t *testing.T) {
	address, _ := proxied(t, 200*time.Millisecond)
	client, err := net.Dial("tcp", address)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	fmt.Fprint(client, "POST /mcp HTTP/1.1\r\nHost: executor\r\nContent-Length: 100\r\n\r\nabc")
	client.SetReadDeadline(time.Now().Add(10 * time.Second))
	response, err := http.ReadResponse(bufio.NewReader(client), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	message, _ := io.ReadAll(response.Body)
	if response.StatusCode != http.StatusRequestTimeout || !strings.Contains(string(message), "stopped arriving") {
		t.Fatalf("got %d %q", response.StatusCode, message)
	}
}

func TestSlowUploadIsAccepted(t *testing.T) {
	limit := time.Second
	address, received := proxied(t, limit)
	client, err := net.Dial("tcp", address)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	fmt.Fprint(client, "POST /mcp HTTP/1.1\r\nHost: executor\r\nContent-Length: 12\r\n\r\n")
	for range 12 {
		time.Sleep(limit / 10)
		fmt.Fprint(client, "a")
	}
	client.SetReadDeadline(time.Now().Add(10 * time.Second))
	response, err := http.ReadResponse(bufio.NewReader(client), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	answer, err := io.ReadAll(response.Body)
	if err != nil || string(answer) != "done" {
		t.Fatalf("answer %q, error %v", answer, err)
	}
	if body := <-received; body != strings.Repeat("a", 12) {
		t.Fatalf("product received %q", body)
	}
}
