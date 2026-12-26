# Security policy

Notiq keeps passwords and SSH keys, so security reports are very welcome.

## Reporting a problem

**Please don't put the details in a public issue.**

1. Open the [Security tab](https://github.com/trexolab-solution/notiq/security) and press **Report a vulnerability**. The report is visible only to you and the maintainers.
2. If that button isn't there, [open an issue](https://github.com/trexolab-solution/notiq/issues/new) titled "Security contact needed", with **no details**, and we will set up a private way to talk.

It helps to include:

- the Notiq version and your operating system
- the steps to reproduce it
- what someone could do with it

Never send a real password, key or vault file. Make a test vault instead.

## What happens next

We aim to answer within a week, tell you whether we could reproduce it, and say when a fix is planned. Please give us time to release the fix before you publish the details. We will credit you in the release notes if you like.

## Supported versions

Only the [latest release](https://github.com/trexolab-solution/notiq/releases/latest) gets security fixes.

## What Notiq does and doesn't protect against

See the [security model](VAULT.md#security-model). Notiq has not had an independent security audit. Malware on an unlocked PC, and guessing a weak master password from a copied vault file, are outside what it can stop.
