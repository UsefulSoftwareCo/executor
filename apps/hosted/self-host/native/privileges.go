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
	path, err := exec.LookPath(command[0])
	if err != nil {
		return err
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
	if err := os.Setenv("HOME", account.HomeDir); err != nil {
		return err
	}
	return syscall.Exec(path, command, os.Environ())
}
