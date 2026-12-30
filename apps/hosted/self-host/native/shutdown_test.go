package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"testing"
	"time"
)

func TestStopPublicServerClosesOpenRequest(t *testing.T) {
	started := make(chan struct{})
	finished := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-r.Context().Done()
		close(finished)
	}))
	defer server.Close()

	request, err := http.NewRequestWithContext(context.Background(), http.MethodGet, server.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		response, requestErr := http.DefaultClient.Do(request)
		if response != nil {
			response.Body.Close()
		}
		done <- requestErr
	}()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("request did not start")
	}

	stopPublicServer(server.Config)
	select {
	case <-finished:
	case <-time.After(2 * time.Second):
		t.Fatal("open request was not closed")
	}
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("client did not observe shutdown")
	}
}

func TestStopStalledClosesOpenRequest(t *testing.T) {
	started := make(chan struct{})
	finished := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-r.Context().Done()
		close(finished)
	}))
	defer server.Close()

	process := exec.Command("sh", "-c", "trap 'exit 0' TERM; sleep 30")
	if err := process.Start(); err != nil {
		t.Fatal(err)
	}
	stopped := make(chan error, 1)
	go func() { stopped <- process.Wait() }()
	request, err := http.NewRequestWithContext(context.Background(), http.MethodGet, server.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		response, requestErr := http.DefaultClient.Do(request)
		if response != nil {
			response.Body.Close()
		}
		if requestErr != nil {
			return
		}
	}()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("request did not start")
	}

	if err := stopStalled(server.Config, process.Process, stopped, time.Second); err != errWorkerdStalled {
		t.Fatalf("stopStalled error = %v, want %v", err, errWorkerdStalled)
	}
	select {
	case <-finished:
	case <-time.After(2 * time.Second):
		t.Fatal("open request was not closed")
	}
}
