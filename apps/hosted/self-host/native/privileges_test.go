package main

import (
	"os"
	"os/exec"
	"os/user"
	"strings"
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

func runningAs(t *testing.T, name string, command ...string) (string, error) {
	t.Helper()
	child := exec.Command(os.Args[0], command...)
	child.Env = append(os.Environ(), "EXECUTOR_TEST_RUN_AS="+name)
	output, err := child.CombinedOutput()
	return strings.TrimSpace(string(output)), err
}

func TestRunAsLeavesNothingOfRoot(t *testing.T) {
	if os.Getuid() != 0 {
		t.Skip("only root can become another user")
	}
	account, err := user.Lookup("nobody")
	if err != nil {
		t.Skip("no user named nobody")
	}
	status, err := runningAs(t, "nobody", "cat", "/proc/self/status")
	if err != nil {
		t.Fatalf("%v: %s", err, status)
	}
	// Real, effective, saved and filesystem ids, so nothing can take root back.
	for _, want := range []string{
		"Uid:" + strings.Repeat("\t"+account.Uid, 4),
		"Gid:" + strings.Repeat("\t"+account.Gid, 4),
		"Groups:\t" + account.Gid,
		"CapEff:\t0000000000000000",
	} {
		if !strings.Contains(status, want) {
			t.Errorf("want %q in:\n%s", want, status)
		}
	}
	home, err := runningAs(t, "nobody", "sh", "-c", "echo $HOME")
	if err != nil || home != account.HomeDir {
		t.Errorf("home %q, %v; want %q", home, err, account.HomeDir)
	}
}

func TestRunAsNamesWhatIsMissing(t *testing.T) {
	if output, err := runningAs(t, "no-such-user", "true"); err == nil || !strings.Contains(output, "no-such-user") {
		t.Errorf("an unknown user: %q, %v", output, err)
	}
	current, err := user.Current()
	if err != nil {
		t.Skip(err)
	}
	if output, err := runningAs(t, current.Username, "no-such-command"); err == nil || !strings.Contains(output, "no-such-command") {
		t.Errorf("a missing command: %q, %v", output, err)
	}
}
