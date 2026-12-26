## Check your work

Auxin runs this stack. If a command ends with 2 and says that Auxin
isn't running, ask me to open it.

- Start everything: `auxin up Emails`
- Check the order emails: `auxin flow run "Order emails" --wait --json`
  - It ends with 0 if the checks passed and no worker was seen to fail,
    1 if a check or a worker failed, and 2 if it couldn't run.
  - In the JSON, read `steps[].checks`, `steps[].journey` and `failedWork`.
- Read a log: `auxin logs worker -n 50`
- After a change to a service: `auxin down worker`, then
  `auxin up worker`
- Flows are files in `.auxin/flows/`. Add a request there when you add
  an endpoint.
