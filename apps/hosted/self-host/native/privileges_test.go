package main

import (
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

// The test binary stands in for executor-host, because runAs replaces the process that calls it.
func TestMain(m *testing.M) {
	if name := os.Getenv("EXECUTOR_TEST_RUN_AS"); name != "" {
		os.Unsetenv("EXECUTOR_TEST_RUN_AS")
		if err := runAs(name, os.Args[1:]); err != nil {
			os.Stderr.WriteString(err.Error())
			os.Exit(1)
		}
	}
	os.Exit(m.Run())
}

func runAsChild(name string, command ...string) *exec.Cmd {
	child := exec.Command(os.Args[0], command...)
	child.Env = append(os.Environ(), "EXECUTOR_TEST_RUN_AS="+name)
	return child
}

func output(child *exec.Cmd) (string, error) {
	output, err := child.CombinedOutput()
	return strings.TrimSpace(string(output)), err
}

func TestRunAsLeavesNoRightOfRoot(t *testing.T) {
	if os.Getuid() != 0 {
		t.Skip("only root can become another user")
	}
	account, err := user.Lookup("nobody")
	if err != nil {
		t.Skip("no user named nobody")
	}
	child := runAsChild("nobody", "cat", "/proc/self/status")
	// Groups that a container was started with, as with docker run --group-add.
	child.SysProcAttr = &syscall.SysProcAttr{Credential: &syscall.Credential{Groups: []uint32{0, 4, 42}}}
	status, err := output(child)
	if err != nil {
		t.Fatalf("%v: %s", err, status)
	}
	found := map[string]string{}
	for _, line := range strings.Split(status, "\n") {
		name, value, _ := strings.Cut(line, ":")
		found[name] = strings.Join(strings.Fields(value), " ")
	}
	// Real, effective, saved and filesystem ids, so nothing can take root back.
	for name, want := range map[string]string{
		"Uid":    strings.TrimSpace(strings.Repeat(account.Uid+" ", 4)),
		"Gid":    strings.TrimSpace(strings.Repeat(account.Gid+" ", 4)),
		"Groups": account.Gid,
		"CapInh": "0000000000000000",
		"CapPrm": "0000000000000000",
		"CapEff": "0000000000000000",
		"CapAmb": "0000000000000000",
	} {
		if found[name] != want {
			t.Errorf("%s: %q, want %q", name, found[name], want)
		}
	}
	home, err := output(runAsChild("nobody", "sh", "-c", "echo $HOME"))
	if err != nil || home != account.HomeDir {
		t.Errorf("home %q, %v; want %q", home, err, account.HomeDir)
	}
}

func TestRunAsAllowsMostFiles(t *testing.T) {
	if os.Getuid() != 0 {
		t.Skip("only root can become another user")
	}
	if _, err := user.Lookup("nobody"); err != nil {
		t.Skip("no user named nobody")
	}
	child := runAsChild("nobody", "sh", "-c", "ulimit -Sn; ulimit -Hn")
	child.Args = append([]string{"sh", "-c", `ulimit -Sn 1024; ulimit -Hn 2048; exec "$0" "$@"`}, child.Args...)
	shell, err := exec.LookPath("sh")
	if err != nil {
		t.Fatal(err)
	}
	child.Path = shell
	if limits, err := output(child); err != nil || limits != "2048\n2048" {
		t.Errorf("limits on open files %q, %v; want the soft one at the hard one, 2048", limits, err)
	}
}

func TestRunAsNamesWhatIsMissing(t *testing.T) {
	if text, err := output(runAsChild("no-such-user", "true")); err == nil || !strings.Contains(text, "no-such-user") {
		t.Errorf("an unknown user: %q, %v", text, err)
	}
	if os.Getuid() != 0 {
		return
	}
	if _, err := user.Lookup("nobody"); err != nil {
		t.Skip("no user named nobody")
	}
	if text, err := output(runAsChild("nobody", "no-such-command")); err == nil || !strings.Contains(text, "no-such-command") {
		t.Errorf("a missing command: %q, %v", text, err)
	}
}

// A command that only root can reach is not the one the user would run.
func TestRunAsFindsWhatTheUserCanRun(t *testing.T) {
	if os.Getuid() != 0 {
		t.Skip("only root can become another user")
	}
	if _, err := user.Lookup("nobody"); err != nil {
		t.Skip("no user named nobody")
	}
	closed, open := t.TempDir(), t.TempDir()
	for directory, says := range map[string]string{closed: "roots", open: "everyones"} {
		if err := os.WriteFile(filepath.Join(directory, "which-one"), []byte("#!/bin/sh\necho "+says+"\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for path, mode := range map[string]os.FileMode{filepath.Dir(closed): 0o755, closed: 0o700, open: 0o755} {
		if err := os.Chmod(path, mode); err != nil {
			t.Fatal(err)
		}
	}
	child := runAsChild("nobody", "which-one")
	child.Env = append(child.Env, "PATH="+closed+":"+open+":"+os.Getenv("PATH"))
	if says, err := output(child); err != nil || says != "everyones" {
		t.Errorf("%q, %v; want the one that the user can run", says, err)
	}
}
