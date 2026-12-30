package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestGitArgumentsAcceptTheRepositoryBackend(t *testing.T) {
	b, _ := testBridge(t)
	repo := filepath.Join(b.repositories, "code_1.git")
	oid := strings.Repeat("a", 40)
	zero := strings.Repeat("0", 40)
	// Every command packages/app-source/src/implementation/git-repositories.ts runs.
	for _, args := range [][]string{
		{"init", "--bare", "--object-format=sha1", "--initial-branch=main", "--template=", repo},
		{"--git-dir", repo, "config", "http.receivepack", "true"},
		{"--git-dir", repo, "config", "gc.auto", "0"},
		{"--git-dir", repo, "log", "-50", "--format=%H%x00%an%x00%at%x00%s", "refs/heads/main"},
		{"--git-dir", repo, "for-each-ref", "--format=%(objectname) %(refname)", "refs/heads/__executor/retained-1"},
		{"--git-dir", repo, "cat-file", "-e", oid + "^{commit}"},
		{"--git-dir", repo, "rev-parse", "--verify", "--quiet", "refs/heads/feature/x^{commit}"},
		{"--git-dir", repo, "ls-tree", "-r", "-l", "-z", oid + "^{commit}"},
		{"--git-dir", repo, "cat-file", "blob", oid},
		{"--git-dir", repo, "cat-file", "--batch"},
		{"--git-dir", repo, "ls-tree", "-r", "-z", oid + "^{tree}"},
		{"--git-dir", repo, "hash-object", "-w", "--stdin"},
		{"--git-dir", repo, "unpack-objects", "-q"},
		{"-c", "core.protectNTFS=false", "-c", "core.protectHFS=false", "--git-dir", repo, "update-index", "-z", "--index-info"},
		{"--git-dir", repo, "write-tree"},
		{"--git-dir", repo, "ls-tree", "-r", "-z", "--name-only", oid},
		{"--git-dir", repo, "commit-tree", oid},
		{"--git-dir", repo, "commit-tree", oid, "-p", oid},
		{"--git-dir", repo, "update-ref", "refs/heads/main", oid, zero},
		{"--git-dir", repo, "cat-file", "blob", oid + ":ui/public/-odd name.txt"},
	} {
		got, allowed := b.gitArguments(args)
		if !allowed {
			t.Errorf("refused %q", args)
			continue
		}
		forced := []string{"-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "protocol.allow=never"}
		if want := strings.Join(append(forced, args...), "\x00"); strings.Join(got, "\x00") != want {
			t.Errorf("%q ran as %q", args, got)
		}
	}
}

func TestGitArgumentsRefuseEverythingElse(t *testing.T) {
	b, root := testBridge(t)
	repo := filepath.Join(b.repositories, "code_1.git")
	oid := strings.Repeat("a", 40)
	for _, args := range [][]string{
		{},
		{"--git-dir", repo},
		{"-c", "core.hooksPath=/tmp/hooks", "--git-dir", repo, "write-tree"},
		{"--git-dir", repo, "-c", "core.fsmonitor=touch x", "write-tree"},
		{"-c", "core.sshCommand=touch x", "--git-dir", repo, "write-tree"},
		{"-c", "protocol.ext.allow=always", "--git-dir", repo, "write-tree"},
		{"-c", "uploadpack.packObjectsHook=touch x", "--git-dir", repo, "write-tree"},
		{"--config-env=core.hooksPath=HOOKS", "--git-dir", repo, "write-tree"},
		{"--exec-path=/tmp", "--git-dir", repo, "write-tree"},
		{"-C", "/tmp", "--git-dir", repo, "write-tree"},
		{"--git-dir=" + repo, "write-tree"},
		{"--git-dir", repo, "--git-dir", repo, "write-tree"},
		{"--git-dir", repo, "--work-tree", "/tmp", "write-tree"},
		{"--git-dir", root, "write-tree"},
		{"--git-dir", filepath.Join(b.repositories, "..", "code_1.git"), "write-tree"},
		{"--git-dir", repo, "fetch", "ext::sh -c touch%20x"},
		{"--git-dir", repo, "ls-remote", "--upload-pack=touch x", repo},
		{"--git-dir", repo, "push", "--receive-pack=touch x", repo},
		{"--git-dir", repo, "upload-pack", repo},
		{"--git-dir", repo, "http-backend"},
		{"--git-dir", repo, "config", "core.fsmonitor", "touch x"},
		{"--git-dir", repo, "config", "--add", "http.receivepack", "true"},
		{"--git-dir", repo, "write-tree", "--prefix=x"},
		{"--git-dir", repo, "log", "-50", "--format=%H", "--output=/tmp/x", "refs/heads/main"},
		{"--git-dir", repo, "log", "--ext-diff", "-p", "refs/heads/main"},
		{"--git-dir", repo, "cat-file", "--batch-command"},
		{"--git-dir", repo, "cat-file", "blob", "--textconv"},
		{"--git-dir", repo, "cat-file", "--textconv", oid + ":a"},
		{"--git-dir", repo, "cat-file", "-e", "--upload-pack=x"},
		{"--git-dir", repo, "for-each-ref", "--format=%(objectname) %(refname)", "--shell"},
		{"--git-dir", repo, "for-each-ref", "--format=%(objectname) %(refname)", "refs/tags/v1"},
		{"--git-dir", repo, "rev-parse", "--verify", "--quiet", "refs/heads/-x^{commit}"},
		{"--git-dir", repo, "update-ref", "--stdin"},
		{"--git-dir", repo, "update-ref", "refs/heads/-x", oid, oid},
		{"--git-dir", repo, "update-ref", "refs/remotes/x", oid, oid},
		{"--git-dir", repo, "update-ref", "HEAD", oid, oid},
		{"--git-dir", repo, "commit-tree", oid, "-p", "-S"},
		{"--git-dir", repo, "commit-tree", oid, "-m", "message"},
		{"--git-dir", repo, "ls-tree", "-r", "-z", "--format=x", oid},
		{"--git-dir", repo, "init", "--bare", "--object-format=sha1", "--initial-branch=main", "--template=", repo},
		{"-c", "core.protectNTFS=false", "init", "--bare", "--object-format=sha1", "--initial-branch=main", "--template=", repo},
		{"init", "--bare", "--object-format=sha1", "--initial-branch=main", "--template=" + root, repo},
		{"init", "--bare", "--object-format=sha1", "--initial-branch=main", "--template=", root},
		{"init", "--bare", "--object-format=sha1", "--initial-branch=main", "--template=", "--separate-git-dir=" + root, repo},
	} {
		if got, allowed := b.gitArguments(args); allowed {
			t.Errorf("accepted %q as %q", args, got)
		}
	}
}

func TestGitEnvironmentIsBuiltFromScratch(t *testing.T) {
	b, _ := testBridge(t)
	t.Setenv("GIT_CONFIG_PARAMETERS", "'core.hooksPath'='/tmp/hooks'")
	t.Setenv("GIT_DIR", "/tmp")
	index := filepath.Join(b.temporary, "index-1", "index")
	b.indexes.Store(index, filepath.Dir(index))
	environment, allowed := b.gitEnvironment(b.commandVariables(), map[string]string{
		"GIT_INDEX_FILE": index, "GIT_AUTHOR_NAME": "Executor", "GIT_COMMITTER_EMAIL": "apps@executor.local",
	})
	if !allowed {
		t.Fatal("refused the repository backend's commit variables")
	}
	want := []string{
		"PATH=" + os.Getenv("PATH"),
		"HOME=" + b.temporary,
		"GIT_AUTHOR_NAME=Executor",
		"GIT_COMMITTER_EMAIL=apps@executor.local",
		"GIT_INDEX_FILE=" + index,
		"GIT_TERMINAL_PROMPT=0",
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_CONFIG_GLOBAL=/dev/null",
	}
	if strings.Join(environment, "\n") != strings.Join(want, "\n") {
		t.Fatalf("environment\n%s\nwant\n%s", strings.Join(environment, "\n"), strings.Join(want, "\n"))
	}

	backend := backendEnvironment(b, "/git-receive-pack")
	backend["CONTENT_TYPE"] = "application/x-git-receive-pack-request"
	backend["CONTENT_LENGTH"], backend["HTTP_CONTENT_ENCODING"] = "12", "gzip"
	if _, allowed := b.gitEnvironment(b.backendVariables(), backend); !allowed {
		t.Fatal("refused the repository backend's CGI variables")
	}

	refused := map[string]map[string]string{}
	for _, name := range []string{
		"GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0",
		"GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM", "GIT_CONFIG",
		"GIT_EXEC_PATH", "GIT_SSH", "GIT_SSH_COMMAND", "GIT_ASKPASS", "GIT_EXTERNAL_DIFF",
		"GIT_PAGER", "GIT_EDITOR", "GIT_TEMPLATE_DIR", "GIT_DIR", "GIT_WORK_TREE",
		"GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE",
		"GIT_TRACE", "GIT_PROTOCOL", "HTTP_GIT_PROTOCOL", "PATH", "HOME", "LD_PRELOAD",
		"GIT_TERMINAL_PROMPT", "XDG_CONFIG_HOME",
	} {
		refused["command "+name] = map[string]string{name: "x"}
	}
	refused["index not issued"] = map[string]string{"GIT_INDEX_FILE": filepath.Join(b.temporary, "index-2", "index")}
	for name, environment := range refused {
		if _, allowed := b.gitEnvironment(b.commandVariables(), environment); allowed {
			t.Errorf("/git accepted %s", name)
		}
	}
	for name, change := range map[string][2]string{
		"another project root": {"GIT_PROJECT_ROOT", "/"},
		"path traversal":       {"PATH_INFO", "/../code_1.git/info/refs"},
		"another service":      {"PATH_INFO", "/code_1.git/objects/info/packs"},
		"method":               {"REQUEST_METHOD", "PUT"},
		"length":               {"CONTENT_LENGTH", "-1"},
		"config":               {"GIT_CONFIG_PARAMETERS", "'uploadpack.packObjectsHook'='touch x'"},
		"exec path":            {"GIT_EXEC_PATH", "/tmp"},
		"protocol":             {"GIT_PROTOCOL", "version=2"},
		"index":                {"GIT_INDEX_FILE", index},
	} {
		environment := backendEnvironment(b, "/info/refs")
		environment[change[0]] = change[1]
		if _, allowed := b.gitEnvironment(b.backendVariables(), environment); allowed {
			t.Errorf("/git/http-backend accepted %s", name)
		}
	}
}
