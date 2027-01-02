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
	server := httptest.NewServer(fullDuplex(uploads(compressedHandler(productProxy(socket, workerdIdleTimeout)), limit, unreadUploadTime)))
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

const refusal = `{"message":"The request body is larger than this endpoint accepts."}`

// refusing answers 413 as workerd does: before the body ends, and closing with the rest unread.
func refusing(t *testing.T, unread time.Duration) string {
	t.Helper()
	socket := filepath.Join(t.TempDir(), "product.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	go func() {
		for {
			connection, err := listener.Accept()
			if err != nil {
				return
			}
			go func() {
				defer connection.Close()
				io.ReadFull(connection, make([]byte, 64<<10))
				fmt.Fprintf(connection, "HTTP/1.1 413 Payload Too Large\r\nContent-Type: application/json\r\nContent-Length: %d\r\n\r\n%s", len(refusal), refusal)
			}()
		}
	}()
	server := httptest.NewServer(fullDuplex(uploads(compressedHandler(productProxy(socket, workerdIdleTimeout)), time.Minute, unread)))
	t.Cleanup(server.Close)
	return strings.TrimPrefix(server.URL, "http://")
}

func openUpload(t *testing.T, address string, length int64) net.Conn {
	t.Helper()
	client, err := net.Dial("tcp", address)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { client.Close() })
	client.SetDeadline(time.Now().Add(30 * time.Second))
	fmt.Fprintf(client, "POST /mcp HTTP/1.1\r\nHost: executor\r\nConnection: close\r\nContent-Length: %d\r\n\r\n", length)
	return client
}

func readRefusal(t *testing.T, client net.Conn) {
	t.Helper()
	response, err := http.ReadResponse(bufio.NewReader(client), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	message, err := io.ReadAll(response.Body)
	if err != nil || response.StatusCode != http.StatusRequestEntityTooLarge || string(message) != refusal {
		t.Fatalf("got %d %q, error %v", response.StatusCode, message, err)
	}
}

func TestRefusalReachesAClientThatSendsItsWholeUploadFirst(t *testing.T) {
	const length = 32 << 20
	client := openUpload(t, refusing(t, 20*time.Second), length)
	if sent, err := client.Write(make([]byte, length)); err != nil {
		t.Fatalf("the connection was cut after %d bytes: %v", sent, err)
	}
	readRefusal(t, client)
}

func TestRefusedUploadCannotHoldItsConnection(t *testing.T) {
	const soon = 3 * time.Second
	for name, upload := range map[string]struct {
		piece int
		every time.Duration
	}{"slow": {1, 20 * time.Millisecond}, "fast": {1 << 20, 0}, "silent": {0, 20 * time.Millisecond}} {
		t.Run(name, func(t *testing.T) {
			client := openUpload(t, refusing(t, unreadUploadTime), 1<<40)
			if _, err := client.Write(make([]byte, 128<<10)); err != nil {
				t.Fatal(err)
			}
			readRefusal(t, client)
			answered := time.Now()
			closed := make(chan struct{})
			go func() {
				defer close(closed)
				io.Copy(io.Discard, client)
			}()
			for open := true; open; {
				select {
				case <-closed:
					open = false
				case <-time.After(upload.every):
					client.Write(make([]byte, upload.piece))
				}
			}
			if held := time.Since(answered); held > soon {
				t.Fatalf("held its connection for %v after the answer", held)
			}
		})
	}
}

func TestRefusedUploadCannotSendOnWithoutEnd(t *testing.T) {
	const allowed, buffers = 64 << 20, 32 << 20
	client := openUpload(t, refusing(t, 20*time.Second), 1<<40)
	piece, sent := make([]byte, 1<<20), 0
	for sent <= allowed+buffers {
		n, err := client.Write(piece)
		sent += n
		if err != nil {
			t.Logf("closed after %d bytes", sent)
			return
		}
	}
	t.Fatalf("took %d bytes of a refused upload", sent)
}
