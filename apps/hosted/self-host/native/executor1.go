package main

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"syscall"
	"time"
)

const (
	dataDirectory = "/app/data"
	// Where the Executor 1 image keeps its volume, and the port it listens on.
	executor1Directory = "/data"
	executor1Port      = "4788"
	executor1Image     = "ghcr.io/usefulsoftwareco/executor-selfhost:1.6.13"
	executor1Guide     = "https://executor.sh/docs/run/self-host/storage-and-updates#data-from-executor-1"
	// Every Executor 1 server creates this table at its first start.
	executor1Table = "private_executor_selfhost_settings"
	executor1Page  = "This server found data from Executor 1, so this version did not start. Nothing was changed. The server's logs say what to do.\n"
)

// holdsExecutor1Data reports whether directory holds the SQLite database of an Executor 1 server.
// It only reads bytes, because opening the database would write beside it. Executor 1 can stop with
// everything still in the write-ahead log, so the table's name counts in either file.
func holdsExecutor1Data(directory string) bool {
	database := filepath.Join(directory, "data.db")
	header := []byte("SQLite format 3\x00")
	return fileContains(database, header, int64(len(header))) &&
		(fileContains(database, []byte(executor1Table), -1) || fileContains(database+"-wal", []byte(executor1Table), -1))
}

// fileContains looks for text in the first limit bytes of a regular file, or in all of it when
// limit is negative. A file it cannot read contains nothing.
func fileContains(path string, text []byte, limit int64) bool {
	if info, err := os.Stat(path); err != nil || !info.Mode().IsRegular() {
		return false
	}
	file, err := os.Open(path)
	if err != nil {
		return false
	}
	defer file.Close()
	var content io.Reader = file
	if limit >= 0 {
		content = io.LimitReader(file, limit)
	}
	buffer := make([]byte, 1<<20)
	kept := 0
	for {
		read, err := io.ReadFull(content, buffer[kept:])
		held := buffer[:kept+read]
		if bytes.Contains(held, text) {
			return true
		}
		if err != nil {
			return false
		}
		// The text can continue in the next read.
		kept = copy(buffer, held[len(held)-len(text)+1:])
	}
}

// unused reports whether no server has kept anything in directory yet. A container that still runs
// as Executor 1's user cannot read the image's own directory, so it has kept nothing there either.
func unused(directory string) bool {
	entries, err := os.ReadDir(directory)
	if err != nil {
		return errors.Is(err, os.ErrNotExist) || errors.Is(err, os.ErrPermission)
	}
	return !slices.ContainsFunc(entries, func(entry os.DirEntry) bool {
		return entry.Name() != "lost+found" && entry.Name() != ".executor.lock"
	})
}

// executor1Refusal says why this version must not start on directory, or nothing when it may. A
// server that already has its own data always starts, whatever lies beside it. standard is the
// image's own data directory and old the one Executor 1 used: a new server in standard stops while
// Executor 1's volume is still mounted at old, because then most likely only the image was changed.
func executor1Refusal(directory, standard, old string) string {
	if exists(filepath.Join(directory, "product")) {
		return ""
	}
	if holdsExecutor1Data(directory) {
		setting := ""
		if directory != standard {
			setting = " and without EXECUTOR_DATA_DIR"
		}
		return fmt.Sprintf("Executor did not start, and it changed nothing in your data. The data in %s is from Executor 1, and this version can't open it. To go on using it, run the Executor 1 image, %s, on the same volume. To start this version beside it, use a second container with a new, empty volume at %s%s. Guide: %s", directory, executor1Image, standard, setting, executor1Guide)
	}
	if directory == standard && unused(directory) && holdsExecutor1Data(old) {
		return fmt.Sprintf("Executor did not start, and it changed nothing in your data. The volume at %s holds data from Executor 1. This version doesn't use it and would start as a new, empty server. To go on using your data, run the Executor 1 image, %s, on the same volume. To start this version beside it, use a second container with a new, empty volume at %s and nothing at %s. Guide: %s", old, executor1Image, standard, old, executor1Guide)
	}
	return ""
}

// executor1Notice names Executor 1 data that a running server leaves alone, or is empty.
func executor1Notice(directory, old string) string {
	for _, place := range slices.Compact([]string{directory, old}) {
		if holdsExecutor1Data(place) {
			return fmt.Sprintf("%s also holds data from Executor 1. This version doesn't use or change it. Guide: %s", place, executor1Guide)
		}
	}
	return ""
}

// refuse logs message once and answers every request with 503 until the container is stopped. An
// exit would make Docker restart the container again and again. The health check fails meanwhile.
// It answers on Executor 1's port too, for people who still open the old address.
func refuse(message string) error {
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGINT, syscall.SIGTERM)
	defer signal.Stop(signals)
	host, port := setting("HOST", "0.0.0.0"), setting("PORT", "4400")
	listener, err := net.Listen("tcp", net.JoinHostPort(host, port))
	// Whoever waits for the line can ask at once.
	fmt.Fprintln(os.Stderr, message)
	if err != nil {
		return err
	}
	server := &http.Server{Handler: http.HandlerFunc(refused), ReadHeaderTimeout: 10 * time.Second}
	defer server.Close()
	stopped := make(chan error, 1)
	go func() { stopped <- server.Serve(listener) }()
	if port != executor1Port {
		if old, err := net.Listen("tcp", net.JoinHostPort(host, executor1Port)); err == nil {
			go server.Serve(old)
		}
	}
	select {
	case <-signals:
		return nil
	case err := <-stopped:
		return err
	}
}

func refused(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("content-type", "text/plain; charset=utf-8")
	w.Header().Set("cache-control", "no-store")
	w.WriteHeader(http.StatusServiceUnavailable)
	io.WriteString(w, executor1Page)
}

// refuseCommand is what the image's entrypoint runs in place of command after it found, as root,
// a reason not to start.
func refuseCommand(message string, command []string) error {
	if slices.Equal(command, []string{"executor-host", "serve"}) {
		return refuse(message)
	}
	return errors.New(message)
}
