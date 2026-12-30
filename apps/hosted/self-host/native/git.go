package main

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
)

// Git reads configuration, helper programs and hooks from its arguments and environment, so
// whoever chooses them chooses what runs on the host. The bridge therefore runs only the
// invocations the repository backend makes (packages/app-source/src/implementation/
// git-repositories.ts), against repositories in its own directory, with an environment it
// builds itself. A change to the backend's Git commands needs the matching shape here.

// Configuration every Git process gets. Callers cannot pass `-c`, so nothing overrides it.
var safeConfig = []string{
	"-c", "core.hooksPath=/dev/null",
	"-c", "core.fsmonitor=false",
	"-c", "protocol.allow=never",
}

var (
	objectID         = regexp.MustCompile(`^[0-9a-f]{40}$`)
	commitOrTree     = regexp.MustCompile(`^[0-9a-f]{40}(?:\^\{(?:commit|tree)\})?$`)
	committed        = regexp.MustCompile(`^[0-9a-f]{40}\^\{commit\}$`)
	blobAtPath       = regexp.MustCompile(`^[0-9a-f]{40}:[^\x00]+$`)
	branch           = regexp.MustCompile(`^refs/heads/[a-zA-Z0-9_][a-zA-Z0-9/_-]{0,127}$`)
	branchCommit     = regexp.MustCompile(`^refs/heads/[a-zA-Z0-9_][a-zA-Z0-9/_-]{0,127}\^\{commit\}$`)
	repositoryName   = regexp.MustCompile(`^[a-zA-Z0-9_-]+\.git$`)
	backendPath      = regexp.MustCompile(`^/[a-zA-Z0-9_-]+\.git/(?:info/refs|git-upload-pack|git-receive-pack)$`)
	decimal          = regexp.MustCompile(`^[0-9]+$`)
	anyValue         = regexp.MustCompile(`^`)
	logFormat        = "--format=%H%x00%an%x00%at%x00%s"
	forEachRefFormat = "--format=%(objectname) %(refname)"
)

// matches reports whether args are exactly parts, each a literal string, a pattern or a check.
func matches(args []string, parts ...any) bool {
	if len(args) != len(parts) {
		return false
	}
	for index, part := range parts {
		switch part := part.(type) {
		case string:
			if args[index] != part {
				return false
			}
		case *regexp.Regexp:
			if !part.MatchString(args[index]) {
				return false
			}
		case func(string) bool:
			if !part(args[index]) {
				return false
			}
		default:
			return false
		}
	}
	return true
}

// The arguments each subcommand may take after `--git-dir <repository>`.
var subcommands = map[string]func([]string) bool{
	"cat-file": func(a []string) bool {
		return matches(a, "-e", committed) || matches(a, "blob", objectID) ||
			matches(a, "blob", blobAtPath) || matches(a, "--batch")
	},
	"commit-tree": func(a []string) bool {
		return matches(a, objectID) || matches(a, objectID, "-p", objectID)
	},
	"config": func(a []string) bool {
		return matches(a, "http.receivepack", "true") || matches(a, "gc.auto", "0")
	},
	"for-each-ref":   func(a []string) bool { return matches(a, forEachRefFormat, branch) },
	"hash-object":    func(a []string) bool { return matches(a, "-w", "--stdin") },
	"log":            func(a []string) bool { return matches(a, "-50", logFormat, "refs/heads/main") },
	"rev-parse":      func(a []string) bool { return matches(a, "--verify", "--quiet", branchCommit) },
	"unpack-objects": func(a []string) bool { return matches(a, "-q") },
	"update-index":   func(a []string) bool { return matches(a, "-z", "--index-info") },
	"update-ref":     func(a []string) bool { return matches(a, branch, objectID, objectID) },
	"write-tree":     func(a []string) bool { return matches(a) },
	"ls-tree": func(a []string) bool {
		return matches(a, "-r", "-l", "-z", commitOrTree) || matches(a, "-r", "-z", commitOrTree) ||
			matches(a, "-r", "-z", "--name-only", commitOrTree)
	},
}

// The configuration a caller may set: path checks Git applies on Windows and macOS, turned off
// so a source file keeps the name it was saved with.
var callerConfig = map[string]bool{"core.protectNTFS=false": true, "core.protectHFS=false": true}

func (b *bridge) repository(path string) bool {
	return filepath.Dir(path) == b.repositories && repositoryName.MatchString(filepath.Base(path))
}

// gitArguments returns the command line for one caller invocation, or false when the bridge
// does not run it.
func (b *bridge) gitArguments(args []string) ([]string, bool) {
	directory := ""
	rest := args
	for len(rest) >= 2 {
		if rest[0] == "-c" && callerConfig[rest[1]] {
			rest = rest[2:]
		} else if rest[0] == "--git-dir" && directory == "" && b.repository(rest[1]) {
			directory = rest[1]
			rest = rest[2:]
		} else {
			break
		}
	}
	if len(rest) == 0 {
		return nil, false
	}
	var allowed bool
	if rest[0] == "init" {
		allowed = directory == "" && len(rest) == len(args) && matches(
			rest[1:], "--bare", "--object-format=sha1", "--initial-branch=main", "--template=", b.repository,
		)
	} else if check, known := subcommands[rest[0]]; known {
		allowed = directory != "" && check(rest[1:])
	}
	if !allowed {
		return nil, false
	}
	return append(append([]string{}, safeConfig...), args...), true
}

// The variables each endpoint accepts, by exact name, with a check of the value.
func (b *bridge) commandVariables() map[string]func(string) bool {
	index := func(value string) bool { _, issued := b.indexes.Load(value); return issued }
	identity := anyValue.MatchString
	return map[string]func(string) bool{
		"GIT_INDEX_FILE":      index,
		"GIT_AUTHOR_NAME":     identity,
		"GIT_AUTHOR_EMAIL":    identity,
		"GIT_COMMITTER_NAME":  identity,
		"GIT_COMMITTER_EMAIL": identity,
	}
}

func (b *bridge) backendVariables() map[string]func(string) bool {
	return map[string]func(string) bool{
		"GIT_PROJECT_ROOT":      func(value string) bool { return value == b.repositories },
		"GIT_HTTP_EXPORT_ALL":   func(value string) bool { return value == "1" },
		"PATH_INFO":             backendPath.MatchString,
		"REQUEST_METHOD":        func(value string) bool { return value == "GET" || value == "POST" },
		"QUERY_STRING":          anyValue.MatchString,
		"CONTENT_TYPE":          anyValue.MatchString,
		"CONTENT_LENGTH":        decimal.MatchString,
		"HTTP_CONTENT_ENCODING": anyValue.MatchString,
		"REMOTE_USER":           anyValue.MatchString,
		"SERVER_PROTOCOL":       anyValue.MatchString,
	}
}

// gitEnvironment builds a Git process's whole environment: the bridge's PATH and private home,
// the accepted caller variables, then the settings that keep system and user configuration out.
func (b *bridge) gitEnvironment(allowed map[string]func(string) bool, environment map[string]string) ([]string, bool) {
	names := make([]string, 0, len(environment))
	for name, value := range environment {
		check, known := allowed[name]
		if !known || !check(value) {
			return nil, false
		}
		names = append(names, name)
	}
	sort.Strings(names)
	result := []string{"PATH=" + os.Getenv("PATH"), "HOME=" + b.temporary}
	for _, name := range names {
		result = append(result, name+"="+environment[name])
	}
	return append(result, "GIT_TERMINAL_PROMPT=0", "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null"), true
}
