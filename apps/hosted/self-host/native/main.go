// The native host owns volume locks, key files, Git processes and workerd's lifetime.
// Product operations, authentication and telemetry execute in workerd.
package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

// memoryPressureMiB is where workerd starts collecting garbage in every isolate: 60% of the
// container's cgroup v2 memory limit, leaving room below the limit for a collection to take
// effect before the kernel reclaims or kills. Zero, which turns the check off, when the limit
// file is missing or says "max".
func memoryPressureMiB(limitFile string) uint64 {
	limit, err := os.ReadFile(limitFile)
	if err != nil {
		return 0
	}
	limitBytes, err := strconv.ParseUint(strings.TrimSpace(string(limit)), 10, 64)
	if err != nil {
		return 0
	}
	return limitBytes / 1024 / 1024 * 60 / 100
}

func setting(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}
func randomKey() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}
func randomUUID() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// privateAppOrigins checks a JSON array of exact HTTP(S) origins, each written as a browser writes an
// origin: lowercase, without a path, credentials or a default port. It returns the array as JSON.
func privateAppOrigins(value string) (string, error) {
	invalid := errors.New("EXECUTOR_APPS_ALLOW_PRIVATE_ORIGINS must be a JSON array of exact HTTP(S) origins, such as [\"https://my-host.tail1234.ts.net\"]")
	if value == "" {
		return "[]", nil
	}
	var origins []string
	if json.Unmarshal([]byte(value), &origins) != nil || origins == nil {
		return "", invalid
	}
	for _, origin := range origins {
		if !canonicalOrigin(origin) {
			return "", invalid
		}
	}
	encoded, err := json.Marshal(origins)
	if err != nil {
		return "", invalid
	}
	return string(encoded), nil
}

// canonicalOrigin accepts exactly the strings a browser URL parser returns as an origin: lowercase
// scheme and host, canonical IP literals, and only a non-default port without leading zeros. Any
// other spelling could never equal a request's origin, so it is refused at startup.
func canonicalOrigin(origin string) bool {
	scheme, rest, ok := strings.Cut(origin, "://")
	defaultPort := map[string]string{"http": "80", "https": "443"}[scheme]
	if !ok || defaultPort == "" {
		return false
	}
	host, port, hasPort := rest, "", false
	if strings.HasPrefix(rest, "[") {
		end := strings.Index(rest, "]")
		if end < 0 {
			return false
		}
		host = rest[1:end]
		after := rest[end+1:]
		if after != "" {
			if !strings.HasPrefix(after, ":") {
				return false
			}
			port, hasPort = after[1:], true
		}
		address, err := netip.ParseAddr(host)
		if err != nil || !address.Is6() || address.Zone() != "" || address.Is4In6() || address.String() != host {
			return false
		}
	} else {
		host, port, hasPort = strings.Cut(rest, ":")
		if !canonicalDomain(host) {
			return false
		}
	}
	if hasPort {
		number, err := strconv.Atoi(port)
		if err != nil || strconv.Itoa(number) != port || number < 1 || number > 65535 || port == defaultPort {
			return false
		}
	}
	return true
}

func canonicalDomain(host string) bool {
	if host == "" {
		return false
	}
	for _, character := range host {
		if !(character >= 'a' && character <= 'z' || character >= '0' && character <= '9' || strings.ContainsRune("-._", character)) {
			return false
		}
	}
	labels := strings.Split(strings.TrimSuffix(host, "."), ".")
	last := labels[len(labels)-1]
	numeric := last != "" && strings.Trim(last, "0123456789") == ""
	hexadecimal := strings.HasPrefix(last, "0x") && strings.Trim(last[2:], "0123456789abcdef") == ""
	if !numeric && !hexadecimal {
		return true
	}
	address, err := netip.ParseAddr(host)
	return err == nil && address.Is4() && address.String() == host
}

func exists(path string) bool { _, err := os.Stat(path); return err == nil }
func saveKey(path, value string) error {
	file, err := os.CreateTemp(filepath.Dir(path), ".key-")
	if err != nil {
		return err
	}
	temporary := file.Name()
	defer os.Remove(temporary)
	if err = file.Chmod(0600); err == nil {
		_, err = io.WriteString(file, value)
	}
	if err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err = os.Rename(temporary, path); err != nil {
		return err
	}
	parent, err := os.Open(filepath.Dir(path))
	if err != nil {
		return err
	}
	defer parent.Close()
	return parent.Sync()
}
func configuration(directory string, exporting bool) (map[string]string, error) {
	values := map[string]string{}
	for _, entry := range os.Environ() {
		name, value, _ := strings.Cut(entry, "=")
		if strings.HasPrefix(name, "EXECUTOR_") || strings.HasPrefix(name, "OTEL_") || strings.HasPrefix(name, "BETTER_AUTH_") || strings.HasPrefix(name, "SSO_") || strings.HasPrefix(name, "FIRST_PARTY_") || name == "NODE_ENV" || name == "DO_NOT_TRACK" {
			values[name] = value
		}
	}
	if exporting {
		values["EXECUTOR_STORAGE_EXPORT"] = "true"
		return values, nil
	}
	origin := os.Getenv("BETTER_AUTH_URL")
	if origin == "" {
		if domain := os.Getenv("RAILWAY_PUBLIC_DOMAIN"); domain != "" {
			if !regexp.MustCompile(`^[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$`).MatchString(domain) {
				return nil, errors.New("RAILWAY_PUBLIC_DOMAIN must be a hostname")
			}
			origin = "https://" + domain
		} else {
			origin = "http://localhost:" + setting("PORT", "4400")
		}
	}
	parsed, err := url.Parse(origin)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.User != nil || parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" {
		return nil, errors.New("BETTER_AUTH_URL must be an HTTP(S) origin without a trailing slash")
	}
	values["BETTER_AUTH_URL"] = origin
	values["EXECUTOR_REPOSITORIES_DIR"] = filepath.Join(directory, "repositories")
	existing := exists(filepath.Join(directory, "hosted.pglite")) || exists(filepath.Join(directory, "product"))
	keys := []struct {
		name, file string
		valid      func(string) bool
	}{
		{"BETTER_AUTH_SECRET", "auth-secret.key", func(v string) bool { return len(v) >= 32 }},
		{"EXECUTOR_ENCRYPTION_KEY", "encryption.key", func(v string) bool { return regexp.MustCompile(`^[0-9a-fA-F]{64}$`).MatchString(v) }},
	}
	for _, key := range keys {
		value := os.Getenv(key.name)
		saved := value == ""
		path := filepath.Join(directory, key.file)
		if value == "" {
			content, err := os.ReadFile(path)
			if err == nil {
				value = string(content)
				if err = os.Chmod(path, 0600); err != nil {
					return nil, err
				}
			} else if !errors.Is(err, os.ErrNotExist) {
				return nil, err
			} else if existing {
				return nil, fmt.Errorf("%s is missing for an existing database; restore its original value", key.name)
			} else {
				value = randomKey()
				if err = saveKey(path, value); err != nil {
					return nil, err
				}
			}
		}
		if !key.valid(value) {
			if saved {
				return nil, fmt.Errorf("Saved %s is invalid; restore its original file or environment value", key.name)
			}
			return nil, fmt.Errorf("%s is invalid; restore its original value", key.name)
		}
		values[key.name] = value
	}
	// Analytics identity is not needed to read existing data: a missing or invalid file is replaced.
	identities := []struct {
		name, file string
		valid      func(string) bool
		generate   func() string
	}{
		{"EXECUTOR_INSTALL_ID", "install-id", func(v string) bool {
			return regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`).MatchString(v)
		}, randomUUID},
		{"EXECUTOR_ANALYTICS_SECRET", "analytics-secret.key", func(v string) bool { return regexp.MustCompile(`^[0-9a-fA-F]{64}$`).MatchString(v) }, randomKey},
	}
	for _, identity := range identities {
		if value := os.Getenv(identity.name); identity.valid(value) {
			values[identity.name] = value
			continue
		}
		path := filepath.Join(directory, identity.file)
		content, err := os.ReadFile(path)
		value := strings.TrimSpace(string(content))
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
		if err != nil || !identity.valid(value) {
			value = identity.generate()
			if err = saveKey(path, value); err != nil {
				return nil, err
			}
		}
		values[identity.name] = value
	}
	// Node's platform names, matching the native hosts.
	arch := runtime.GOARCH
	if arch == "amd64" {
		arch = "x64"
	}
	values["EXECUTOR_HOST_OS"] = runtime.GOOS
	values["EXECUTOR_HOST_ARCH"] = arch
	return values, nil
}

// Retain the previous proper-lockfile heartbeat, so an old image cannot open
// PostgreSQL while the workerd image owns the product volume.
func lockVolume(directory string) (func(), error) {
	if err := os.MkdirAll(directory, 0700); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(filepath.Join(directory, ".executor.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		file.Close()
		return nil, errors.New("run one Executor instance per product volume")
	}
	lock := filepath.Join(directory, "hosted.pglite.lock")
	if err = os.Mkdir(lock, 0700); errors.Is(err, os.ErrExist) {
		deadline := time.Now().Add(12 * time.Second)
		for {
			info, statErr := os.Stat(lock)
			if errors.Is(statErr, os.ErrNotExist) {
				break
			}
			if statErr != nil || time.Now().After(deadline) {
				file.Close()
				return nil, errors.New("the product volume is locked by another process")
			}
			if time.Since(info.ModTime()) >= 10*time.Second {
				break
			}
			time.Sleep(100 * time.Millisecond)
		}
		if err = os.Remove(lock); err == nil || errors.Is(err, os.ErrNotExist) {
			err = os.Mkdir(lock, 0700)
		}
	}
	if err != nil {
		file.Close()
		return nil, err
	}
	done := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		ticker := time.NewTicker(2 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-done:
				return
			case now := <-ticker.C:
				if err := os.Chtimes(lock, now, now); err != nil {
					fmt.Fprintln(os.Stderr, "Product volume lock heartbeat failed")
					os.Exit(1)
				}
			}
		}
	}()
	return func() { close(done); wg.Wait(); os.Remove(lock); file.Close() }, nil
}

type bridge struct {
	config                  map[string]string
	repositories, temporary string
	indexes                 sync.Map
}

func decode(w http.ResponseWriter, r *http.Request, body any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 48<<20)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(body); err != nil {
		http.Error(w, "Invalid host request", 400)
		return false
	}
	var trailing any
	if decoder.Decode(&trailing) != io.EOF {
		http.Error(w, "Invalid host request", 400)
		return false
	}
	return true
}
func reply(w http.ResponseWriter, value any) {
	w.Header().Set("content-type", "application/json")
	if err := json.NewEncoder(w).Encode(value); err != nil {
		return
	}
}
func (b *bridge) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/configuration" && r.Method == "GET" {
		reply(w, b.config)
		return
	}
	if r.Method != "POST" {
		http.NotFound(w, r)
		return
	}
	switch r.URL.Path {
	case "/git":
		var input struct {
			Args        []string          `json:"args"`
			Input       []byte            `json:"input"`
			Environment map[string]string `json:"environment"`
		}
		if !decode(w, r, &input) {
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
		defer cancel()
		args, allowed := b.gitArguments(input.Args)
		if !allowed {
			http.Error(w, "Invalid Git command", 400)
			return
		}
		environment, allowed := b.gitEnvironment(b.commandVariables(), input.Environment)
		if !allowed {
			http.Error(w, "Invalid Git environment", 400)
			return
		}
		command := exec.CommandContext(ctx, "git", args...)
		command.Env = environment
		command.Stdin = bytes.NewReader(input.Input)
		command.Stderr = io.Discard
		output := &limitedOutput{maximum: 64 << 20}
		command.Stdout = output
		err := command.Run()
		code := 0
		if err != nil {
			var exit *exec.ExitError
			if errors.As(err, &exit) {
				code = exit.ExitCode()
			} else {
				http.Error(w, "Git process failed", 503)
				return
			}
		}
		if output.exceeded {
			http.Error(w, "Git output too large", 413)
			return
		}
		reply(w, struct {
			Code   int    `json:"code"`
			Output []byte `json:"output"`
		}{code, output.Bytes()})
	case "/git/http-backend":
		// One Git HTTP request, streamed both ways so neither the pack nor a clone is held
		// in memory. The request's own context ends the process when the client goes away.
		var environment map[string]string
		if err := json.Unmarshal([]byte(r.Header.Get("executor-git-environment")), &environment); err != nil {
			http.Error(w, "Invalid host request", 400)
			return
		}
		processEnvironment, allowed := b.gitEnvironment(b.backendVariables(), environment)
		if !allowed {
			http.Error(w, "Invalid Git environment", 400)
			return
		}
		command := exec.CommandContext(r.Context(), "git", append(append([]string{}, safeConfig...), "http-backend")...)
		command.Env = processEnvironment
		command.Stdin = r.Body
		command.Stderr = io.Discard
		output, err := command.StdoutPipe()
		if err != nil {
			http.Error(w, "Git process failed", 503)
			return
		}
		// Git may write progress before it has read the whole push.
		controller := http.NewResponseController(w)
		if err := controller.EnableFullDuplex(); err != nil {
			http.Error(w, "Git process failed", 503)
			return
		}
		if err := command.Start(); err != nil {
			http.Error(w, "Git process failed", 503)
			return
		}
		w.Header().Set("content-type", "application/octet-stream")
		buffer := make([]byte, 64<<10)
		for {
			read, err := output.Read(buffer)
			if read > 0 {
				if _, err := w.Write(buffer[:read]); err != nil {
					break
				}
				controller.Flush()
			}
			if err != nil {
				break
			}
		}
		command.Wait()
	case "/git/directory":
		var input struct {
			Path string `json:"path"`
		}
		if !decode(w, r, &input) {
			return
		}
		if !b.repository(input.Path) {
			http.Error(w, "Invalid repository", 400)
			return
		}
		if err := os.MkdirAll(input.Path, 0700); err != nil {
			http.Error(w, "Cannot create repository", 503)
			return
		}
		reply(w, struct{}{})
	case "/git/index":
		var input struct{}
		if !decode(w, r, &input) {
			return
		}
		directory, err := os.MkdirTemp(b.temporary, "index-")
		if err != nil {
			http.Error(w, "Cannot create index", 503)
			return
		}
		index := filepath.Join(directory, "index")
		b.indexes.Store(index, directory)
		reply(w, map[string]string{"index": index})
	case "/git/index/remove":
		var input struct {
			Index string `json:"index"`
		}
		if !decode(w, r, &input) {
			return
		}
		directory, ok := b.indexes.LoadAndDelete(input.Index)
		if !ok {
			http.Error(w, "Unknown index", 400)
			return
		}
		if err := os.RemoveAll(directory.(string)); err != nil {
			http.Error(w, "Cannot remove index", 503)
			return
		}
		reply(w, struct{}{})
	default:
		http.NotFound(w, r)
	}
}

type limitedOutput struct {
	bytes.Buffer
	maximum  int
	exceeded bool
}

func (b *limitedOutput) Write(data []byte) (int, error) {
	if b.Len()+len(data) > b.maximum {
		b.exceeded = true
		return 0, errors.New("output limit")
	}
	return b.Buffer.Write(data)
}

func serve(mode string) error {
	directory, err := filepath.Abs(setting("EXECUTOR_DATA_DIR", dataDirectory))
	if err != nil {
		return err
	}
	// The entrypoint asks this too, before it prepares the directory. It does neither in a
	// container that starts as another user than root.
	if message := executor1Refusal(directory, dataDirectory, executor1Directory); message != "" {
		if mode == "export" {
			return errors.New(message)
		}
		return refuse(message)
	}
	release, err := lockVolume(directory)
	if err != nil {
		return err
	}
	defer release()
	// Beside the start, which never waits for a look through a large file.
	go func() {
		if notice := executor1Notice(directory, executor1Directory); notice != "" {
			fmt.Fprintln(os.Stderr, notice)
		}
	}()
	values, err := configuration(directory, mode == "export")
	if err != nil {
		return err
	}
	if mode == "export" {
		values["EXECUTOR_STORAGE_EXPORT"] = "true"
	}
	runtime, err := filepath.Abs(setting("EXECUTOR_RUNTIME_DIR", "/app"))
	if err != nil {
		return err
	}
	temporary, err := os.MkdirTemp("", "executor-host-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(temporary)
	// The telemetry collector's data directory. The variable's name is historical: it named the
	// directory of Motel, the collector earlier images ran, and operators may have set it.
	telemetry, err := filepath.Abs(setting("EXECUTOR_MOTEL_DATA_DIR", "/app/motel-data"))
	if err != nil {
		return err
	}
	if telemetry == directory || strings.HasPrefix(telemetry, directory+string(os.PathSeparator)) || strings.HasPrefix(directory, telemetry+string(os.PathSeparator)) {
		return errors.New("EXECUTOR_MOTEL_DATA_DIR must be separate from the product data directory")
	}
	if mode == "export" {
		telemetry = filepath.Join(temporary, "telemetry")
	}
	if err = os.MkdirAll(telemetry, 0700); err != nil {
		return err
	}
	productRoot, err := filepath.EvalSymlinks(directory)
	if err != nil {
		return err
	}
	telemetryRoot, err := filepath.EvalSymlinks(telemetry)
	if err != nil {
		return err
	}
	if telemetryRoot == productRoot || strings.HasPrefix(telemetryRoot, productRoot+string(os.PathSeparator)) || strings.HasPrefix(productRoot, telemetryRoot+string(os.PathSeparator)) {
		return errors.New("Telemetry and product data cannot share a datastore")
	}
	productInfo, err := os.Stat(productRoot)
	if err != nil {
		return err
	}
	telemetryInfo, err := os.Stat(telemetryRoot)
	if err != nil {
		return err
	}
	if os.SameFile(productInfo, telemetryInfo) {
		return errors.New("Telemetry and product data cannot share a datastore")
	}
	appsPlatform := values[appsPlatformSetting] != "false"
	paths := map[string]string{"product-data": filepath.Join(directory, "product"), "app-data": filepath.Join(directory, "workerd"), "workflow-data": filepath.Join(directory, "workerd", "workflows"), "builds": filepath.Join(directory, "builds")}
	if appsPlatform {
		paths["apps-host-data"] = filepath.Join(directory, "apps-host", "data")
		paths["apps-host-objects"] = filepath.Join(directory, "apps-host", "objects")
	}
	if mode == "export" {
		// Export must not wake retained workflow alarms while their product callbacks
		// are offline. Only the product actor opens its live durable store.
		paths["app-data"] = filepath.Join(temporary, "apps")
		paths["workflow-data"] = filepath.Join(temporary, "workflows")
		if appsPlatform {
			paths["apps-host-objects"] = filepath.Join(temporary, "apps-host-objects")
		}
	}
	for _, path := range paths {
		if err = os.MkdirAll(path, 0700); err != nil {
			return err
		}
	}
	repositories := filepath.Join(directory, "repositories")
	if err = os.MkdirAll(repositories, 0700); err != nil {
		return err
	}
	socket := filepath.Join(temporary, "native.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		return err
	}
	defer listener.Close()
	server := &http.Server{Handler: &bridge{config: values, repositories: repositories, temporary: temporary}, ReadHeaderTimeout: 10 * time.Second}
	defer server.Close()
	serverError := make(chan error, 1)
	go func() { serverError <- server.Serve(listener) }()
	configFile := "workerd-without-apps-platform.capnp"
	if appsPlatform {
		configFile = "workerd.capnp"
	}
	config, err := os.ReadFile(filepath.Join(runtime, configFile))
	if err != nil {
		return err
	}
	// The generated file contains paths, the dashboard origin, the npm registry and the app network policy, never keys.
	// App requests for the dashboard origin reach the product through a service binding, so the
	// bundled Executor app never needs private fetch. Other private destinations are an explicit opt-in.
	privateFetch := values["EXECUTOR_APPS_ALLOW_PRIVATE_FETCH"]
	if privateFetch == "" || mode == "export" {
		privateFetch = "false"
	}
	if privateFetch != "true" && privateFetch != "false" {
		return errors.New("EXECUTOR_APPS_ALLOW_PRIVATE_FETCH must be true or false")
	}
	config = bytes.ReplaceAll(config, []byte("@@APPS_PRIVATE_FETCH@@"), []byte(privateFetch))
	// Exact origins app code may reach on a private address while private fetch is off. This list is
	// separate from EXECUTOR_URL_ALLOW_HTTP_ORIGINS, which covers only Executor's own requests.
	privateOrigins := "[]"
	if mode != "export" {
		if privateOrigins, err = privateAppOrigins(values["EXECUTOR_APPS_ALLOW_PRIVATE_ORIGINS"]); err != nil {
			return err
		}
	}
	config = bytes.ReplaceAll(config, []byte(`"@@APPS_PRIVATE_ORIGINS@@"`), []byte(strconv.Quote(privateOrigins)))
	// The two lists are separate, so an operator with only Executor's own list learns how to let apps in too.
	if own := strings.TrimSpace(values["EXECUTOR_URL_ALLOW_HTTP_ORIGINS"]); appsPlatform && mode != "export" && privateFetch == "false" && values["EXECUTOR_APPS_ALLOW_PRIVATE_ORIGINS"] == "" && own != "" && own != "[]" {
		fmt.Fprintln(os.Stderr, "EXECUTOR_URL_ALLOW_HTTP_ORIGINS covers only Executor's own MCP import and sign-in requests. To let apps reach a private address too, list its origin in EXECUTOR_APPS_ALLOW_PRIVATE_ORIGINS.")
	}
	// The most app Workers workerd keeps loaded; the apps Worker applies its default for null.
	appWorkers := "null"
	if value := values["EXECUTOR_APP_WORKERS"]; value != "" {
		number, err := strconv.Atoi(value)
		if err != nil || number < 1 {
			return errors.New("EXECUTOR_APP_WORKERS must be a positive integer")
		}
		appWorkers = strconv.Itoa(number)
	}
	config = bytes.ReplaceAll(config, []byte("@@APP_WORKERS@@"), []byte(appWorkers))
	// Seconds an idle app Worker stays loaded; zero turns idle unloading off, null keeps the default.
	appWorkerIdle := "null"
	if value := values["EXECUTOR_APP_WORKER_IDLE_SECONDS"]; value != "" {
		number, err := strconv.Atoi(value)
		if err != nil || number < 0 {
			return errors.New("EXECUTOR_APP_WORKER_IDLE_SECONDS must be a non-negative integer")
		}
		appWorkerIdle = strconv.Itoa(number)
	}
	config = bytes.ReplaceAll(config, []byte("@@APP_WORKER_IDLE_SECONDS@@"), []byte(appWorkerIdle))
	stall, err := readStallSettings(values)
	if err != nil {
		return err
	}
	config = bytes.ReplaceAll(config, []byte("@@MEMORY_PRESSURE_MB@@"), []byte(strconv.FormatUint(memoryPressureMiB("/sys/fs/cgroup/memory.max"), 10)))
	config = bytes.ReplaceAll(config, []byte("@@SELF_ORIGIN@@"), []byte(strconv.Quote(values["BETTER_AUTH_URL"])))
	// App builds install packages from this registry; empty selects the public registry.
	registry := values["EXECUTOR_NPM_REGISTRY"]
	if registry != "" {
		parsed, err := url.Parse(registry)
		if err != nil || parsed.Host == "" || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.User != nil {
			return errors.New("EXECUTOR_NPM_REGISTRY must be an HTTP(S) URL")
		}
	}
	config = bytes.ReplaceAll(config, []byte("@@NPM_REGISTRY@@"), []byte(strconv.Quote(registry)))
	if appsPlatform {
		// The vendor sets this release ships.
		shipped := filepath.Join(runtime, "apps-host-shipped", "vendor")
		if err := os.MkdirAll(shipped, 0o755); err != nil && !exists(shipped) {
			return err
		}
		config = bytes.ReplaceAll(config, []byte("@@APPS_HOST_SHIPPED@@"), []byte(strings.Trim(strconv.Quote(shipped), "\"")))
		shippedSets := []byte("[]")
		if manifest, err := os.ReadFile(filepath.Join(shipped, "supported.json")); err == nil {
			if !json.Valid(manifest) {
				return errors.New("the shipped vendor sets' supported.json is not JSON")
			}
			shippedSets = manifest
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
		config = bytes.ReplaceAll(config, []byte(`"@@APPS_HOST_SHIPPED_SETS@@"`), []byte(strconv.Quote(string(shippedSets))))
		pageVendor := []byte("null")
		if set, err := os.ReadFile(filepath.Join(shipped, "page-files.json")); err == nil {
			if !json.Valid(set) {
				return errors.New("the shipped page vendor set's page-files.json is not JSON")
			}
			pageVendor = set
		} else if errors.Is(err, os.ErrNotExist) {
			fmt.Fprintln(os.Stderr, "The app host ships no page vendor set, so it builds no page without its own build configuration: such a deploy is refused with the page's own words")
		} else {
			return err
		}
		config = bytes.ReplaceAll(config, []byte(`"@@APPS_HOST_PAGE_VENDOR@@"`), []byte(strconv.Quote(string(pageVendor))))
	}
	config = bytes.ReplaceAll(config, []byte("@@RUNTIME@@"), []byte(strings.Trim(strconv.Quote(runtime), "\"")))
	service := `"product"`
	if mode == "export" {
		service = `(name="product",entrypoint="ProductExport")`
	}
	config = bytes.ReplaceAll(config, []byte("@@PRODUCT_SERVICE@@"), []byte(service))
	certificates := []string{}
	if path := os.Getenv("NODE_EXTRA_CA_CERTS"); path != "" {
		bundle, err := os.ReadFile(path)
		if err != nil {
			return errors.New("Cannot read NODE_EXTRA_CA_CERTS")
		}
		for len(bytes.TrimSpace(bundle)) > 0 {
			block, rest := pem.Decode(bundle)
			if block == nil || block.Type != "CERTIFICATE" {
				return errors.New("NODE_EXTRA_CA_CERTS must contain PEM certificates")
			}
			if _, err := x509.ParseCertificate(block.Bytes); err != nil {
				return errors.New("Invalid extra CA certificate")
			}
			certificates = append(certificates, strconv.Quote(string(pem.EncodeToMemory(block))))
			bundle = rest
		}
	}
	config = bytes.ReplaceAll(config, []byte("@@EXTRA_CA_CERTIFICATES@@"), []byte(strings.Join(certificates, ",")))
	configPath := filepath.Join(temporary, "workerd.capnp")
	if err = os.WriteFile(configPath, config, 0600); err != nil {
		return err
	}
	port := setting("PORT", "4400")
	number, err := strconv.Atoi(port)
	if err != nil || number < 1 || number > 65535 {
		return errors.New("PORT must be between 1 and 65535")
	}
	proxies, err := trustedProxies(os.Getenv("EXECUTOR_TRUSTED_PROXIES"))
	if err != nil {
		return err
	}
	// The collector listens only on a private Unix socket. The product reaches it through its
	// COLLECTOR binding and operators through `executor-host telemetry`; no address an app or a
	// browser can fetch reaches it. The socket lives in this host's own temporary directory, so
	// containers that share TMPDIR and mount their product volumes at the same path never share or
	// remove each other's collector.
	collector := filepath.Join(temporary, "collector.sock")
	args := []string{"serve", configPath, "-I/", "--experimental", "--external-addr=native=unix:" + socket, "--external-addr=collector=unix:" + collector, "--socket-addr=http=unix:" + filepath.Join(temporary, "product.sock")}
	for name, path := range paths {
		args = append(args, "--directory-path="+name+"="+path)
	}
	if mode == "export" {
		args = append(args, "--socket-addr=http=unix:"+filepath.Join(temporary, "export.sock"))
	}
	command := exec.Command(filepath.Join(runtime, "workerd"), args...)
	configureChild(command)
	command.Stdout = os.Stderr
	command.Stderr = os.Stderr
	// The apps Worker seals credential handles with a secret derived from the encryption key, so
	// handles survive a restart and no one else knows it. It reaches workerd only in its
	// environment, never in the configuration file. Handles sealed under the constant earlier
	// images used are refused after the upgrade; apps get new ones on their next invocation.
	command.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + temporary, "EXECUTOR_CREDENTIAL_HANDLE_SECRET=" + credentialHandleSecret(values["EXECUTOR_ENCRYPTION_KEY"])}
	for _, name := range []string{"SSL_CERT_FILE", "SSL_CERT_DIR"} {
		if value := os.Getenv(name); value != "" {
			command.Env = append(command.Env, name+"="+value)
		}
	}
	command.Dir = runtime
	if err = command.Start(); err != nil {
		return err
	}
	stopped := make(chan error, 1)
	go func() { stopped <- command.Wait() }()
	if mode == "export" {
		defer func() {
			command.Process.Signal(syscall.SIGTERM)
			select {
			case <-stopped:
			case <-time.After(15 * time.Second):
				command.Process.Kill()
				<-stopped
			}
		}()
		if len(os.Args) != 3 {
			return errors.New("usage: executor-host export /path/to/new-backup.tar")
		}
		return exportDatabase(filepath.Join(temporary, "export.sock"), os.Args[2])
	}
	forget, err := recordTelemetrySocket(directory, collector)
	if err != nil {
		command.Process.Kill()
		<-stopped
		return err
	}
	defer forget()
	stopCollector := supervise(func() *exec.Cmd {
		// A collector that was killed leaves its socket file behind, and the collector never
		// removes a path it did not create; this directory is the host's own, so the next one
		// binds the same path.
		os.Remove(collector)
		command := exec.Command(filepath.Join(runtime, "executor-collector"), append([]string{"serve", "--data=" + telemetry, "--listen=unix:" + collector}, collectorBounds...)...)
		configureChild(command)
		// Its one stdout line says it is listening; its log is JSON lines on stderr.
		command.Stdout = os.Stderr
		command.Stderr = os.Stderr
		command.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + temporary}
		command.Dir = runtime
		return command
	}, time.Second, 30*time.Second, time.After)
	defer stopCollector()

	life := &lifeSigns{}
	proxy := productProxy(filepath.Join(temporary, "product.sock"), workerdIdleTimeout, proxies...)
	proxy.Transport = lifeTransport{RoundTripper: proxy.Transport, life: life}
	publicListener, err := net.Listen("tcp", net.JoinHostPort(setting("HOST", "0.0.0.0"), port))
	if err != nil {
		command.Process.Kill()
		<-stopped
		return err
	}
	opened := make(chan struct{})
	public := &http.Server{Handler: startingGate(opened, publicHandler(proxy)), ReadHeaderTimeout: 10 * time.Second}
	defer public.Close()
	go func() { serverError <- public.Serve(publicListener) }()
	stopAnnouncing := make(chan struct{})
	defer close(stopAnnouncing)
	// The stall check arms on the product's first ready answer.
	ready := make(chan struct{})
	go func() {
		if announceReady(filepath.Join(temporary, "product.sock"), values["BETTER_AUTH_URL"], startupProgressInterval, time.Second, os.Stderr, opened, stopAnnouncing) {
			close(ready)
		}
	}()
	stalled := make(chan stallReport)
	stopWatching := make(chan struct{})
	var watching sync.WaitGroup
	if stall.seconds > 0 {
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		pid := command.Process.Pid
		watching.Go(func() {
			watchStalls(stall, ready, ticker.C, func() (threadSample, error) { return readThread(pid) }, healthProbe(filepath.Join(temporary, "product.sock"), stallProbeTimeout), life, busyCPU("/sys/fs/cgroup/cpu.max"), os.Stderr, stalled, stopWatching)
		})
	}
	// The check stops before any shutdown begins, so a slow stop is never counted as a stall.
	endWatching := sync.OnceFunc(func() { close(stopWatching); watching.Wait() })
	defer endWatching()
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGINT, syscall.SIGTERM)
	defer signal.Stop(signals)
	select {
	case err := <-stopped:
		return err
	case <-stalled:
		endWatching()
		return stopStalled(public, command.Process, stopped, stallGrace)
	case <-signals:
	case err := <-serverError:
		if !errors.Is(err, http.ErrServerClosed) {
			fmt.Fprintln(os.Stderr, "Native host stopped")
		}
	}
	endWatching()
	stopPublicServer(public)
	command.Process.Signal(syscall.SIGTERM)
	select {
	case err := <-stopped:
		return err
	case <-time.After(15 * time.Second):
		command.Process.Kill()
		return <-stopped
	}
}

// stopPublicServer closes the listener and every active client connection before the
// supervised workerd begins its shutdown. This keeps host shutdown bounded by workerd's grace period even when a client left a request open.
func stopPublicServer(public *http.Server) {
	ctx, cancel := context.WithTimeout(context.Background(), publicShutdownGrace)
	defer cancel()
	if err := public.Shutdown(ctx); err != nil {
		_ = public.Close()
	}
}

const publicShutdownGrace = time.Second

// collectorBounds are the bounds the image gives its telemetry collector, the ones it gave Motel:
// four exports at once of at most 16 MiB each, a week of telemetry in at most 1 GiB.
var collectorBounds = []string{"--max-pending=4", "--max-export-bytes=16777216", "--max-store-mb=1024", "--retention-hours=168"}

// appsPlatformSetting switches new-format apps off when it is exactly "false"; they are on otherwise.
const appsPlatformSetting = "EXECUTOR_APPS_PLATFORM"

// startupProgressInterval is how often the log says the product is still opening.
const startupProgressInterval = 15 * time.Second

// announceReady opens the product as soon as workerd starts and reports when it can serve.
// workerd creates the product only when something calls it, so on a fresh volume the database
// would otherwise initialize only once the first visitor or health probe arrived. It asks the
// product's /health until one answers 200, waiting retry after the first failure and doubling up
// to 30 seconds, and logs every progress interval while it waits. It closes opened when the
// product first answers, ready or not, and returns once the product is ready, with true, or done
// closes.
func announceReady(socket, origin string, progress, retry time.Duration, log io.Writer, opened chan<- struct{}, done <-chan struct{}) bool {
	started := time.Now()
	fmt.Fprintln(log, "Executor is starting. The first start initializes the database, which can take a minute or more on slower hardware.")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		select {
		case <-done:
			cancel()
		case <-ctx.Done():
		}
	}()
	// A fresh connection each time: a pooled one could reach workerd as it closes it.
	client := &http.Client{Transport: &http.Transport{
		DisableKeepAlives: true,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", socket)
		},
	}}
	ticker := time.NewTicker(progress)
	defer ticker.Stop()
	var answered sync.Once
	ready := func() <-chan bool {
		result := make(chan bool, 1)
		go func() {
			request, _ := http.NewRequestWithContext(ctx, http.MethodGet, "http://product.internal/health", nil)
			request.Header.Set("x-executor-client-ip", "127.0.0.1")
			response, err := client.Do(request)
			if err != nil {
				result <- false
				return
			}
			response.Body.Close()
			answered.Do(func() { close(opened) })
			result <- response.StatusCode == http.StatusOK
		}()
		return result
	}
	answer := ready()
	var again <-chan time.Time
	for {
		select {
		case <-done:
			return false
		case <-ticker.C:
			fmt.Fprintf(log, "Executor is still starting (%s)\n", time.Since(started).Round(time.Second))
		case ok := <-answer:
			answer = nil
			if ok {
				fmt.Fprintf(log, "Executor is ready at %s (started in %s)\n", origin, time.Since(started).Round(time.Second))
				return true
			}
			again = time.After(retry)
			retry = min(retry*2, 30*time.Second)
		case <-again:
			again = nil
			answer = ready()
		}
	}
}

// startingGate answers 503 at once until opened closes, instead of holding every request while
// the product opens its database, which can take a minute on slow hardware. opened closes when
// the product first answers; a product that failed to open then answers for itself, so its error
// reaches the operator instead of a permanent "starting".
func startingGate(opened <-chan struct{}, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-opened:
			next.ServeHTTP(w, r)
		default:
			w.Header().Set("Retry-After", "5")
			http.Error(w, "Executor is starting", http.StatusServiceUnavailable)
		}
	})
}

// publicHandler serves the public listener. fullDuplex sits outside the compressor so it reaches
// the connection's own writer; Git's streamed requests and responses pass through unencoded.
func publicHandler(proxy http.Handler) http.Handler {
	return fullDuplex(uploads(compressedHandler(proxy), uploadPauseLimit, unreadUploadTime))
}

// A request body may not pause for longer than this.
const uploadPauseLimit = 60 * time.Second

// What a client may still send once it has its answer, before its connection closes. The time is
// what net/http itself waits before it closes a connection that could have been kept alive.
const (
	unreadUploadTime  = 500 * time.Millisecond
	unreadUploadBytes = 64 << 20
)

// uploads ends a request whose body stops arriving. Only a read in progress has a deadline:
// a product that reads slowly, or an answer that streams for hours, is not affected.
//
// It also lets a 413, which comes before the end of the body, reach a client that asked for the
// connection to close. If that client declared the body's length, net/http closes the
// connection at once, which resets it while the client still sends, and the client can lose the
// answer: nginx, which asks for that by default, then answers 502. So the rest of the body is read
// and dropped first, within the limits above. In every other case net/http itself waits.
func uploads(next http.Handler, pause, unread time.Duration) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Body == nil || r.Body == http.NoBody {
			next.ServeHTTP(w, r)
			return
		}
		body := &upload{ReadCloser: r.Body, connection: http.NewResponseController(w), limit: pause, closing: r.Close && r.ContentLength > 0}
		r = r.WithContext(context.WithValue(r.Context(), uploadKey{}, body))
		r.Body = body
		next.ServeHTTP(w, r)
		if body.closing {
			if body.refused.Load() && !body.ended.Load() {
				body.drop(unread)
			}
			body.ReadCloser.Close()
		}
	})
}

// uploadKey is the context key of a request's upload.
type uploadKey struct{}

func uploadOf(r *http.Request) *upload {
	body, _ := r.Context().Value(uploadKey{}).(*upload)
	return body
}

type upload struct {
	io.ReadCloser
	connection *http.ResponseController
	limit      time.Duration
	// closing is whether net/http would close the connection right after the answer.
	closing bool
	// paused is set once the body paused too long. The proxy's error does not always say so: the
	// transport can report the connection it closed as a result instead.
	paused atomic.Bool
	// refused is set once the product answered 413.
	refused atomic.Bool
	// ended is set once the body was read to its end.
	ended atomic.Bool
	// closed is set once the proxy is done with the body.
	closed atomic.Bool

	mutex sync.Mutex
	// until is when drop stops reading. The transport may still be in a read when drop starts, so
	// from then on no read sets another deadline.
	until time.Time
}

func (b *upload) deadline(at time.Time) {
	b.mutex.Lock()
	defer b.mutex.Unlock()
	if b.until.IsZero() {
		b.connection.SetReadDeadline(at)
	}
}

func (b *upload) Read(data []byte) (int, error) {
	if b.closed.Load() {
		return 0, http.ErrBodyReadAfterClose
	}
	b.deadline(time.Now().Add(b.limit))
	n, err := b.ReadCloser.Read(data)
	if errors.Is(err, io.EOF) {
		b.ended.Store(true)
	}
	if errors.Is(err, os.ErrDeadlineExceeded) {
		b.paused.Store(true)
	} else {
		b.deadline(time.Time{})
	}
	return n, err
}

// Close leaves the body of a closing connection to uploads: drop cannot read it once it is closed.
func (b *upload) Close() error {
	b.closed.Store(true)
	if b.closing {
		return nil
	}
	return b.ReadCloser.Close()
}

// drop sends the answer, then reads the rest of the body and keeps none of it.
func (b *upload) drop(limit time.Duration) {
	b.closed.Store(true)
	b.connection.Flush()
	b.mutex.Lock()
	b.until = time.Now().Add(limit)
	b.connection.SetReadDeadline(b.until)
	b.mutex.Unlock()
	io.CopyN(io.Discard, b.ReadCloser, unreadUploadBytes)
}

// fullDuplex lets a response start before its request body is read. A Git push streams its
// pack through to git http-backend, which answers with headers first; without this, Go stops
// reading an HTTP/1 request body once the response starts and the push is cut short.
//
// It needs Go 1.27. In Go 1.26 the proxy could return while its transport still read the body,
// for example when workerd answered before the body arrived. The server then panicked reading
// the client's next request on the connection, and when the transport's own read panicked
// instead, the whole host process exited.
func fullDuplex(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.NewResponseController(w).EnableFullDuplex()
		next.ServeHTTP(w, r)
	})
}

// credentialHandleSecret derives the apps Worker's credential handle secret from the instance's
// encryption key, as the Node host does: HMAC-SHA256 of a fixed label, in hex.
func credentialHandleSecret(encryptionKey string) string {
	mac := hmac.New(sha256.New, []byte(encryptionKey))
	mac.Write([]byte("executor credential handles"))
	return hex.EncodeToString(mac.Sum(nil))
}

// workerd serves HTTP with kj's default HttpServerSettings; its pipelineTimeout
// closes a keep-alive connection after 5 seconds without a request.
const workerdIdleTimeout = 5 * time.Second

// The proxy closes pooled connections at half workerd's idle timeout, so it never
// sends a request on a connection workerd is closing. Go replays only requests
// that are safe to repeat, so losing that race failed a POST.
//
// For the same reason the proxy never reuses a connection that carried a request
// body. workerd closes a connection after an answer that left the body unread,
// without Connection: close. Every request crosses into the product's Durable
// Object, and past that hop workerd does not first read the rest of the body as
// it otherwise would. The next request the pool sent on that connection, from any
// client, failed with 502. See notes/self-host-workerd.md.

// workerdConn is the proxy's connection to workerd. workerd can answer a request before it
// reads the body, and it closes the connection within about 50 µs with the body unread. A body
// write after that fails. Go's transport returns that failure, which the proxy answers 502,
// unless it has already read the answer; it does not wait for one. So a write that failed
// because workerd stopped reading returns only once the connection's reads have ended or the
// transport has closed it. By then the transport has read workerd's answer, or found there is
// none.
//
// It embeds the *net.UnixConn rather than a net.Conn to keep its CloseWrite. After a protocol
// upgrade such as a WebSocket's, the proxy passes the client's half-close to workerd through it;
// without it, the proxy closes both connections and drops what workerd sends afterwards.
type workerdConn struct {
	*net.UnixConn
	readsEnded chan struct{}
	endReads   sync.Once
}

func (c *workerdConn) Write(data []byte) (int, error) {
	n, err := c.UnixConn.Write(data)
	// Linux reports workerd's close as EPIPE or ECONNRESET, macOS also as ENOTCONN.
	if errors.Is(err, syscall.EPIPE) || errors.Is(err, syscall.ECONNRESET) || errors.Is(err, syscall.ENOTCONN) {
		<-c.readsEnded
	}
	return n, err
}

// Read's first error ends the reads. After a protocol upgrade the transport hands the connection
// to the proxy, which reads it and closes it later; its reader then sees workerd close.
func (c *workerdConn) Read(data []byte) (int, error) {
	n, err := c.UnixConn.Read(data)
	if err != nil {
		c.endReads.Do(func() { close(c.readsEnded) })
	}
	return n, err
}

func (c *workerdConn) Close() error {
	c.endReads.Do(func() { close(c.readsEnded) })
	return c.UnixConn.Close()
}

func productProxy(socket string, upstreamIdleTimeout time.Duration, trusted ...netip.Prefix) *httputil.ReverseProxy {
	return &httputil.ReverseProxy{
		Rewrite: func(request *httputil.ProxyRequest) {
			request.SetURL(&url.URL{Scheme: "http", Host: "product.internal"})
			request.Out.Host = request.In.Host
			// A body may be left unread, so its connection closes after the answer. Only the
			// connection to workerd closes; the client keeps its own.
			request.Out.Close = request.In.ContentLength != 0
			address := clientAddress(request.In.RemoteAddr, request.In.Header.Values("X-Forwarded-For"), trusted)
			request.Out.Header.Set("x-executor-client-ip", address)
			// Only the host's own stall check may ask for an untraced /health.
			request.Out.Header.Del(hostProbeHeader)
		},
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				conn, err := (&net.Dialer{}).DialUnix(ctx, "unix", nil, &net.UnixAddr{Name: socket, Net: "unix"})
				if err != nil {
					return nil, err
				}
				return &workerdConn{UnixConn: conn, readsEnded: make(chan struct{})}, nil
			},
			IdleConnTimeout: upstreamIdleTimeout / 2,
		},
		FlushInterval: -1,
		ModifyResponse: func(response *http.Response) error {
			if body := uploadOf(response.Request); body != nil {
				body.refused.Store(response.StatusCode == http.StatusRequestEntityTooLarge)
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			// Until workerd listens, its socket is missing or refuses connections.
			if errors.Is(err, syscall.ENOENT) || errors.Is(err, syscall.ECONNREFUSED) {
				http.Error(w, "Executor is starting", http.StatusServiceUnavailable)
				return
			}
			if body := uploadOf(r); body != nil && body.paused.Load() {
				w.Header().Set("Connection", "close")
				http.Error(w, "The request stopped arriving, so Executor ended it. Send it again.", http.StatusRequestTimeout)
				return
			}
			if r.Context().Err() == nil {
				fmt.Fprintln(os.Stderr, "Executor request failed:", r.Method, err)
			}
			http.Error(w, "Executor did not complete the request", http.StatusBadGateway)
		},
	}
}

// supervise keeps an auxiliary process running beside the product: it restarts the process
// after an exit, waiting from minDelay up to maxDelay between attempts, and the product never
// waits for it. A process that ran longer than maxDelay restarts after minDelay again. after
// starts each wait. The returned function stops the process and waits for it to exit.
func supervise(newCommand func() *exec.Cmd, minDelay, maxDelay time.Duration, after func(time.Duration) <-chan time.Time) func() {
	done := make(chan struct{})
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		delay := minDelay
		for {
			command := newCommand()
			started := time.Now()
			if err := command.Start(); err != nil {
				fmt.Fprintln(os.Stderr, "Telemetry collector could not start:", err)
			} else {
				exited := make(chan struct{})
				go func() { command.Wait(); close(exited) }()
				select {
				case <-exited:
					fmt.Fprintln(os.Stderr, "Telemetry collector stopped; restarting")
				case <-done:
					command.Process.Signal(syscall.SIGTERM)
					select {
					case <-exited:
					case <-time.After(15 * time.Second):
						command.Process.Kill()
						<-exited
					}
					return
				}
			}
			if time.Since(started) > maxDelay {
				delay = minDelay
			}
			select {
			case <-after(delay):
			case <-done:
				return
			}
			delay = min(delay*2, maxDelay)
		}
	}()
	var once sync.Once
	return func() {
		once.Do(func() { close(done) })
		<-finished
	}
}

// healthTimeout is how long `executor-host health` waits for /health. Every response, /health
// included, waits while the product commits its storage: SQLite syncs each commit to disk on the
// thread that runs all of the product's JavaScript. On a slow disk under 30 apps' schedules one
// commit held /health for up to 16.5 seconds, and a 4-second wait failed 3.6% of checks. 29 seconds
// covers those stalls and gives up just before the image's HEALTHCHECK, which allows 30, ends it.
const healthTimeout = 29 * time.Second

// checkHealth reports whether the product on port answers /health with 200 within timeout.
func checkHealth(port string, timeout time.Duration) error {
	client := http.Client{Timeout: timeout}
	response, err := client.Get("http://127.0.0.1:" + port + "/health")
	if err != nil {
		return err
	}
	response.Body.Close()
	if response.StatusCode != 200 {
		return errors.New("Executor is not ready")
	}
	return nil
}

func main() {
	mode := "serve"
	if len(os.Args) > 1 {
		mode = os.Args[1]
	}
	var err error
	switch mode {
	case "serve", "export":
		err = serve(mode)
	case "telemetry":
		err = queryTelemetry(os.Args[2:], os.Stdout)
	case "executor-1":
		// The entrypoint reads the answer: empty when nothing stops the start.
		var directory string
		if directory, err = filepath.Abs(setting("EXECUTOR_DATA_DIR", dataDirectory)); err == nil {
			fmt.Print(executor1Refusal(directory, dataDirectory, executor1Directory))
		}
	case "refuse":
		if len(os.Args) < 3 {
			err = errors.New("usage: executor-host refuse <message> <command>")
		} else {
			err = refuseCommand(os.Args[2], os.Args[3:])
		}
	case "run-as":
		if len(os.Args) < 4 {
			err = errors.New("usage: executor-host run-as <user> <command>")
		} else {
			err = runAs(os.Args[2], os.Args[3:])
		}
	case "health":
		err = checkHealth(setting("PORT", "4400"), healthTimeout)
	default:
		err = errors.New("expected serve, export, health, or telemetry")
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "Executor:", err)
		os.Exit(1)
	}
}

// telemetryRecord names the file in the product volume that holds the serving host's collector
// socket path. Only the host holding the volume lock writes or removes it.
func telemetryRecord(directory string) string {
	return filepath.Join(directory, ".executor-telemetry")
}

// recordTelemetrySocket publishes the collector's socket path for `executor-host telemetry` in the
// same container. The returned function removes the record when the host stops.
func recordTelemetrySocket(directory, socket string) (func(), error) {
	record := telemetryRecord(directory)
	pending := record + ".tmp"
	if err := os.WriteFile(pending, []byte(socket), 0600); err != nil {
		return nil, err
	}
	if err := os.Rename(pending, record); err != nil {
		os.Remove(pending)
		return nil, err
	}
	return func() { os.Remove(record) }, nil
}

// queryTelemetry reads the bundled collector's API for an operator in the container, for example
// `executor-host telemetry '/api/traces?limit=20'`. It writes the response body to output.
func queryTelemetry(args []string, output io.Writer) error {
	if len(args) != 1 || !strings.HasPrefix(args[0], "/") {
		return errors.New("usage: executor-host telemetry '/api/traces?limit=20'")
	}
	directory, err := filepath.Abs(setting("EXECUTOR_DATA_DIR", dataDirectory))
	if err != nil {
		return err
	}
	// A host stopped without cleanup leaves a record of a socket nothing serves; dialing it fails.
	recorded, err := os.ReadFile(telemetryRecord(directory))
	if errors.Is(err, os.ErrNotExist) {
		return errors.New("the telemetry collector is not running")
	}
	if err != nil {
		return err
	}
	socket := string(recorded)
	if !filepath.IsAbs(socket) {
		return errors.New(telemetryRecord(directory) + " does not name a socket")
	}
	transport := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", socket)
	}}
	defer transport.CloseIdleConnections()
	client := http.Client{Transport: transport, Timeout: 30 * time.Second}
	response, err := client.Get("http://collector.internal" + args[0])
	if err != nil {
		return errors.New("the telemetry collector is not running")
	}
	defer response.Body.Close()
	if _, err = io.Copy(output, response.Body); err != nil {
		return err
	}
	if response.StatusCode != 200 {
		return fmt.Errorf("the telemetry collector answered %d", response.StatusCode)
	}
	return nil
}

// Publish a completed PostgreSQL archive without replacing an existing backup.
func exportDatabase(socket, destination string) error {
	deadline := time.Now().Add(30 * time.Second)
	for !exists(socket) {
		if time.Now().After(deadline) {
			return errors.New("export worker did not start")
		}
		time.Sleep(50 * time.Millisecond)
	}
	transport := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", socket)
	}}
	defer transport.CloseIdleConnections()
	client := http.Client{Transport: transport, Timeout: 10 * time.Minute}
	response, err := client.Get("http://product.internal/export")
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != 200 || response.Header.Get("content-type") != "application/x-tar" {
		return errors.New("database export failed")
	}
	file, err := os.CreateTemp(filepath.Dir(destination), ".executor-export-")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if err = file.Chmod(0600); err == nil {
		_, err = io.Copy(file, response.Body)
	}
	if err == nil {
		err = file.Sync()
	}
	closed := file.Close()
	if err != nil {
		return err
	}
	if closed != nil {
		return closed
	}
	if err = os.Link(file.Name(), destination); err != nil {
		return err
	}
	directory, err := os.Open(filepath.Dir(destination))
	if err != nil {
		return err
	}
	defer directory.Close()
	return directory.Sync()
}
