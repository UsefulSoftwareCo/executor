package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"strconv"
	"syscall"
)

// runAs replaces this process with command, run as the named user with that user's groups and home.
// The entrypoint calls it once, as root, after it has prepared the volumes. The groups go first,
// because only root may change them, and the user last.
func runAs(name string, command []string) error {
	if len(command) == 0 {
		return errors.New("usage: executor-host run-as <user> <command>")
	}
	account, err := user.Lookup(name)
	if err != nil {
		return err
	}
	uid, err := strconv.Atoi(account.Uid)
	if err != nil {
		return err
	}
	gid, err := strconv.Atoi(account.Gid)
	if err != nil {
		return err
	}
	names, err := account.GroupIds()
	if err != nil {
		return err
	}
	groups := make([]int, 0, len(names))
	for _, name := range names {
		group, err := strconv.Atoi(name)
		if err != nil {
			return err
		}
		groups = append(groups, group)
	}
	if err := syscall.Setgroups(groups); err != nil {
		return fmt.Errorf("set the groups of %s: %w", name, err)
	}
	if err := syscall.Setgid(gid); err != nil {
		return fmt.Errorf("become the group of %s: %w", name, err)
	}
	if err := syscall.Setuid(uid); err != nil {
		return fmt.Errorf("become %s: %w", name, err)
	}
	// Only now, so it is found where that user can run it.
	path, err := exec.LookPath(command[0])
	if err != nil {
		return err
	}
	if err := os.Setenv("HOME", account.HomeDir); err != nil {
		return err
	}
	allowMostFiles()
	return syscall.Exec(path, command, os.Environ())
}

// allowMostFiles raises the soft limit on open files to the hard one for the command as well. Docker
// can start a container with room for 1,024 files, too few for the runtime. Go raises its own limit
// at start but puts the old one back when it becomes another program, unless the limit was set here.
// Where the container may not change it, the command starts with the limit it was given.
func allowMostFiles() {
	var files syscall.Rlimit
	if syscall.Getrlimit(syscall.RLIMIT_NOFILE, &files) == nil {
		files.Cur = files.Max
		_ = syscall.Setrlimit(syscall.RLIMIT_NOFILE, &files)
	}
}
