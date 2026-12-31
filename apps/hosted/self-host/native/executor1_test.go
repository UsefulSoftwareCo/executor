package main

import (
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

const sqliteHeader = "SQLite format 3\x00"

// folder writes files into a new directory; a name that ends in a slash is a directory.
func folder(t *testing.T, files map[string]string) string {
	t.Helper()
	directory := t.TempDir()
	for name, content := range files {
		path := filepath.Join(directory, name)
		var err error
		if strings.HasSuffix(name, "/") {
			err = os.Mkdir(path, 0700)
		} else {
			err = os.WriteFile(path, []byte(content), 0600)
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	return directory
}

func with(files map[string]string, name, content string) map[string]string {
	all := map[string]string{name: content}
	for name, content := range files {
		all[name] = content
	}
	return all
}

var (
	createTable = "CREATE TABLE \"" + executor1Table + "\" (\"key\" text)"
	// Executor 1 stopped normally, or was killed with everything still in the write-ahead log.
	stopped = map[string]string{"data.db": sqliteHeader + createTable, "secret.key": "k", "auth-secret.key": "k"}
	killed  = map[string]string{"data.db": sqliteHeader + strings.Repeat("\x00", 4080), "data.db-wal": strings.Repeat("\x00", 9000) + createTable, "data.db-shm": "", "secret.key": "k", "auth-secret.key": "k"}
	// Its keys were given in the environment.
	keyless = map[string]string{"data.db": sqliteHeader + createTable}
	far     = map[string]string{"data.db": sqliteHeader + strings.Repeat("\x00", 1<<20-len(sqliteHeader)-20) + createTable}
)

func TestExecutor1DataStopsTheStart(t *testing.T) {
	for name, files := range map[string]map[string]string{
		"stopped normally": stopped, "killed": killed, "keys from the environment": keyless,
		"the table's name across two reads":    far,
		"a beta crashed on it before":          with(stopped, ".executor.lock", ""),
		"a beta left a key and got no further": with(stopped, "encryption.key", "k"),
	} {
		t.Run(name, func(t *testing.T) {
			directory := folder(t, files)
			for _, standard := range []string{directory, "/app/data"} {
				got := executor1Refusal(directory, standard, folder(t, nil))
				if !strings.Contains(got, "it changed nothing in your data. The data in "+directory+" is from Executor 1") || !strings.Contains(got, executor1Image) {
					t.Errorf("got %q", got)
				}
				if strings.Contains(got, "EXECUTOR_DATA_DIR") != (directory != standard) {
					t.Errorf("names the setting wrongly: %q", got)
				}
			}
		})
	}
}

func TestOtherDataStarts(t *testing.T) {
	for name, files := range map[string]map[string]string{
		"a new volume":                            nil,
		"a new volume with a disk's own folder":   {"lost+found/": ""},
		"this version's data":                     {"product/": "", "encryption.key": "k", "auth-secret.key": "k", ".executor.lock": ""},
		"this version's data beside Executor 1's": with(stopped, "product/", ""),
		"another program's SQLite database":       {"data.db": sqliteHeader + "CREATE TABLE \"notes\"", "secret.key": "k"},
		"a file that only names the table":        {"data.db": createTable},
		"only keys":                               {"secret.key": "k", "auth-secret.key": "k"},
		"a directory named data.db":               {"data.db/": ""},
	} {
		t.Run(name, func(t *testing.T) {
			directory := folder(t, files)
			if got := executor1Refusal(directory, directory, folder(t, nil)); got != "" {
				t.Errorf("refused: %q", got)
			}
		})
	}
	// Opening a pipe would wait for a writer for ever.
	pipe := t.TempDir()
	if err := syscall.Mkfifo(filepath.Join(pipe, "data.db"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := executor1Refusal(pipe, pipe, pipe); got != "" {
		t.Errorf("a pipe: refused: %q", got)
	}
}

func TestExecutor1VolumeBesideANewServer(t *testing.T) {
	old := folder(t, killed)
	own := func(files map[string]string) string { return folder(t, files) }
	for name, directory := range map[string]string{
		"empty": own(nil), "a disk's own folder": own(map[string]string{"lost+found/": ""}), "missing": filepath.Join(t.TempDir(), "data"),
	} {
		if got := executor1Refusal(directory, directory, old); !strings.Contains(got, "The volume at "+old+" holds data from Executor 1") {
			t.Errorf("%s: got %q", name, got)
		}
	}
	used := own(map[string]string{"product/": ""})
	prepared := own(map[string]string{"encryption.key": "k"})
	for name, directory := range map[string]string{"in use": used, "prepared with a key": prepared} {
		if got := executor1Refusal(directory, directory, old); got != "" {
			t.Errorf("%s: refused: %q", name, got)
		}
	}
	// A directory someone chose is meant for this version.
	if got := executor1Refusal(own(nil), "/app/data", old); got != "" {
		t.Errorf("chosen directory: refused: %q", got)
	}
	if got := executor1Notice(used, old); !strings.HasPrefix(got, old+" also holds data from Executor 1") {
		t.Errorf("notice: got %q", got)
	}
	if got := executor1Notice(used, own(nil)); got != "" {
		t.Errorf("notice without Executor 1 data: %q", got)
	}
}

func TestLookingChangesNothing(t *testing.T) {
	directory := folder(t, killed)
	past := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	for _, path := range []string{filepath.Join(directory, "data.db"), directory} {
		if err := os.Chtimes(path, past, past); err != nil {
			t.Fatal(err)
		}
	}
	if executor1Refusal(directory, directory, directory) == "" {
		t.Fatal("not refused")
	}
	entries, err := os.ReadDir(directory)
	if err != nil || len(entries) != len(killed) {
		t.Fatalf("%d entries, %v", len(entries), err)
	}
	for _, path := range []string{filepath.Join(directory, "data.db"), directory} {
		if info, err := os.Stat(path); err != nil || !info.ModTime().Equal(past) {
			t.Errorf("%s changed: %v", path, err)
		}
	}
}

func TestARefusingServerIsNotHealthy(t *testing.T) {
	reserved, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	_, port, _ := net.SplitHostPort(reserved.Addr().String())
	reserved.Close()
	t.Setenv("HOST", "127.0.0.1")
	t.Setenv("PORT", port)
	ended := make(chan error, 1)
	go func() { ended <- refuseCommand("Executor did not start.", []string{"executor-host", "serve"}) }()
	var response *http.Response
	for range 100 {
		if response, err = http.Get("http://127.0.0.1:" + port + "/mcp"); err == nil {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(response.Body)
	response.Body.Close()
	if response.StatusCode != http.StatusServiceUnavailable || string(body) != executor1Page {
		t.Errorf("%d %q", response.StatusCode, body)
	}
	if checkHealth(port, time.Second) == nil {
		t.Error("the health check passed")
	}
	if err := syscall.Kill(os.Getpid(), syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-ended:
		if err != nil {
			t.Error(err)
		}
	case <-time.After(5 * time.Second):
		t.Error("still running after a stop")
	}
	if err := refuseCommand("Executor did not start.", []string{"executor-host", "export", "/backup.tar"}); err == nil || err.Error() != "Executor did not start." {
		t.Errorf("export: %v", err)
	}
}
