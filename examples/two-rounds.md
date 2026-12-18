# Two rounds in trial

Run commands on the Mac from the same project. This example assumes a successful first use and the default shared installation. Use a new environment name if trial already exists.

```sh
LAB="$HOME/.agents/skills/sandbox-lab/scripts/environment.mjs"
node "$LAB" start trial
guest_trial() {
  local current cli sid
  current=$(node "$LAB" session trial) || return
  cli=$(node -p 'JSON.parse(process.argv[1]).cli' "$current") || return
  sid=$(node -p 'JSON.parse(process.argv[1]).session' "$current") || return
  "$cli" exec --sock "$sid" -- sh -ec "$1"
}
guest_trial 'cd /workspace && apk add --no-cache git && git clone https://github.com/octocat/Hello-World.git && git -C Hello-World rev-parse HEAD'
guest_trial 'cd /workspace/Hello-World && echo "<h1>First visit</h1>" >index.html'
guest_trial 'cd /workspace/Hello-World && (python3 -m http.server 8080 </dev/null >/tmp/web.log 2>&1 &)'
guest_trial 'curl -fsS --retry 4 --retry-connrefused http://127.0.0.1:8080/'
node "$LAB" preview trial 8080
```

Open the returned URL. When finished, export the page and stop the VM.

```sh
node "$LAB" export trial /workspace/Hello-World/index.html
node "$LAB" stop trial
node "$LAB" list
```

Reopen in the same shell or define guest_trial again. A new session is required.

```sh
node "$LAB" start trial
guest_trial 'cd /workspace/Hello-World && git rev-parse HEAD && sed -i s/First/Second/ index.html && cat index.html'
node "$LAB" stop trial
node "$LAB" list
```

Keep trial for further edits or choose it explicitly for removal. Output files remain under .sandbox-lab/artifacts.
