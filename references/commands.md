# Commands

Set LAB to the absolute path of scripts/environment.mjs and run from the project. Every management call returns JSON. Stop on a nonzero exit. Read cli and session from the current session response, preserving them as separate quoted values.

| Command after node "$LAB" | Effect |
|---|---|
| list | Show states, IDs, allocated bytes, last updates and remaining slots |
| start NAME | Create or resume |
| session NAME | Check a running manager and get cli and session |
| scan ABSOLUTE_PATH | Review file names, excluded entries, hashes, size and token |
| import NAME ABSOLUTE_PATH TOKEN | Copy the reviewed selection into a new /workspace/import-… directory |
| export NAME /workspace/file | Stream one regular file into project artifacts with SHA-256 verification |
| preview NAME 8080 | Open a loopback URL for guest port 8080 |
| extend NAME | Add 30 minutes |
| revoke NAME | Close the preview |
| stop NAME | Checkpoint and shut down |
| snapshot STOPPED_NAME BASE | Keep a named copy |
| start NEW_NAME BASE | Branch from a snapshot |
| recover NAME ID [--repair-refcounts] | Recover an offline environment to a verified standalone checkpoint. The option allows recognized QCOW2 refcount repairs on a temporary copy. |
| delete NAME ID | Remove a stopped, unreferenced entry and its disk history, or resume its recorded deletion |

Use the exact scan token for an explicitly selected source. Show the list and exclusions first. Do not import secrets or resolve links to bypass a rejection. Filters cannot identify every credential. Archive directories inside the VM before export. Leave untrusted archives unopened on the host.

For live work use the official CLI from session. Never use bare exec, snapshot, bash or automatic resume to manage a project disk. CLI list shows all visible sessions, including unrelated ones.

```sh
"$CLI" list
"$CLI" exec --sock "$SESSION" -- sh -ec 'cd /workspace && apk add --no-cache git && git clone https://github.com/octocat/Hello-World.git && git -C Hello-World rev-parse HEAD'
"$CLI" attach "$SESSION"
```

Attach is interactive. Redirect stdin and both output streams when starting background services. Check readiness from a later command before publishing the URL. A service can return 502 while warming up.

```sh
"$CLI" exec --sock "$SESSION" -- sh -ec 'cd /workspace/Hello-World && (python3 -m http.server 8080 </dev/null >/tmp/web.log 2>&1 &)'
"$CLI" exec --sock "$SESSION" -- curl -fsS http://127.0.0.1:8080/
node "$LAB" preview trial 8080
node "$LAB" export trial /workspace/Hello-World/README
```
