# Security configuration guide

## Layers

1. **Network.** The server's firewall accepts web traffic only from the staff network. The application checks the address again on every request.
2. **Person.** Password (Argon2id), lock after 5 failures, one active session (a Super Administrator may use two approved devices, one session on each), sign-out after 30 minutes without activity. Super Administrators also enter an authenticator code, once on each new device.
3. **Device.** A private key made and kept by the approved browser signs a one-time challenge at every sign-in **and** every check-in and check-out. The key cannot be read or copied out of the browser. Nobody is asked for a fingerprint or PIN; see the next section.
4. **Time.** Only the server's clock is used.
5. **Database.** Rules in the database itself prevent a second device, a second session, a third Super Administrator, double attendance and overlapping leave. Logs cannot be edited.

## Network settings to make

- Put staff Wi-Fi on its own range. A shared password that students know weakens the network check; use separate accounts per person (WPA2/WPA3-Enterprise) if your equipment allows it.
- Block other networks from reaching the server on the router.
- Do not forward ports, and do not enable UPnP, for this server.
- If the school runs a VPN, give it its own range and add that range as **Block** under Networks. If the router gives VPN users an ordinary staff address, the application **cannot** tell them apart; block them on the router.
- Screen-sharing software on a staff computer also counts as remote access. Remove it from registered computers.
- Guest or repeater devices that hide many phones behind one staff address also defeat the network check.

## Why the address can be trusted

Nginx runs directly on the server's network and sees each phone's real address. It throws away any address the phone claims to have. The application believes only Nginx, and is not reachable from the network directly.

## No fingerprint step

Earlier versions asked for a fingerprint, face or PIN (WebAuthn) when a device was linked, at sign-in and at each check-in. The school had this removed. Approval by a Super Administrator is now the only step for a new device. The check still proves **which device** is used, but no longer **who holds it**: a colleague with an unlocked, signed-in phone could mark attendance on it.

Clearing the browser data deletes the key, and so may an iPhone when the portal was not opened for some weeks. The person then asks for approval again. Devices registered with a fingerprint move to the new key at their next use, provided the browser still has its own secret and the MAC address matches.

## Super Administrator phone with the password only

An optional setting, off by default. It removes the approval and the authenticator code for phones of Super Administrators; the password is then the only protection of the whole system against somebody on the internet. The kind of device is what the browser says about itself, so it does not stop an attacker who pretends to use a phone.

## Forgotten password

The person chooses the new password on the sign-in page and gets a code. Nothing changes until a Super Administrator compares the code and approves. Only a hash and the encrypted copy are stored while it waits, at most 24 hours, and both are deleted by the decision. Someone else can also send such a request, so the code must be asked from the person directly. The approval does not approve a new device.

## Risks that remain

No website can remove these. Plan for them.

| Risk | What reduces it |
|---|---|
| A person hands over their unlocked phone, or shares its PIN | A screen lock, automatic sign-out, the signed policy, spot checks. A camera or staff member at the entrance is the real answer |
| Someone picks up an unlocked phone that is signed in | Not prevented since the fingerprint step was removed at the school's request. The session ends after a period without activity; staff keep a screen lock |
| One phone is used for two people after its browser data was erased | The verification code in person. Never approve a phone you have already approved for someone else |
| A Super Administrator opens a staff member's account | View only, needs their password again, the employee is notified, the audit log names the administrator |
| An administrator approves carelessly | Audit log; the second administrator reviews it |
| Someone inside the network relays traffic for a person outside | Separate staff Wi-Fi, no VPN or remote-control software. The remote person would still need the registered phone |
| A person with full control of the server | They can change anything, including logs. Lock the room, limit SSH, keep off-site backups |
| A stolen server or disk | Backups are encrypted. The live database is not; use Ubuntu full-disk encryption (LUKS) if theft is a concern |

## Secrets

`.env` holds the database passwords and encryption keys. Keep it `chmod 600` and never send it by email or chat. If `APP_ENCRYPTION_KEY` is changed, Super Administrators must set up their authenticator again with `recover-account`.

## Regular checks

- **Weekly:** security log, last backup, server clock.
- **Monthly:** `sudo apt upgrade`; list of active accounts and devices; test a backup.
- **Every six months:** rebuild with updated components: `sudo docker compose build --pull && sudo docker compose up -d`, after a backup. Run `npm audit` in both source folders.

## Passwords that administration can read

Sign-in uses only an Argon2id hash. At the school's request the server also keeps an AES-encrypted copy of every staff password, so that a Super Administrator can look it up on the Accounts page. This is weaker than keeping the hash alone: whoever has both the database and the server's key can read these passwords. It is limited by asking for the administrator's password, by an audit entry for each look, by never keeping a copy for Super Administrators, and by telling staff in the Account Security Policy, which is linked where a password is chosen. A password alone still does not open an account: a new device needs approval. In the cloud version this is off until a Super Administrator switches it on; anybody who holds both the database and APP_ENCRYPTION_KEY could then read these copies.

## Phones: opening without password, and the browser warning

At the school's request an employee's registered phone opens the portal without the password for 30 days after the last sign-in with it (System Settings > Security; 0 switches it off). The phone must still prove its key and its address. It never applies to administrators, computers, or a phone with several accounts, and it ends with Sign out, Force logout, a password reset or a revoked device. Whoever holds the unlocked phone can use the account, so staff need a screen lock. If a phone is lost, revoke it at once.

Phones may also be used without the school's certificate, by continuing after the browser's warning. The connection is then encrypted, but the phone cannot tell the school's server from a false one on the same Wi-Fi, which could then collect a password. A password alone does not open an account, because a new device needs approval. Install the certificate where possible, and always on computers of administrators. For the same reason the Windows server sends no lasting HSTS rule.

## The authenticator code

At the school's request the code is asked only when a Super Administrator sets up a device, no longer at each sign-in or before sensitive actions. On a registered device the password and the device key protect the account. That is weaker than asking each time: somebody who sits at the administrator's computer and knows the password gets in. Lock the computer when leaving it.

## The MAC address check

A registered device that signs in with another address is not refused for good: an administrator approves or rejects the address. The device key is still needed after approval. Earlier addresses are kept in `DeviceAddress`.

The server reads the MAC address from its own network table; a web page or a phone cannot tell it. It is an extra condition beside the device key, not a replacement: a MAC address can be copied by someone with technical knowledge, and phones show a made-up ("private") address for each Wi-Fi. A copied address alone never opens an account, because the password and the key inside the registered phone are still needed.

It works only where phones and server share one network. If a router stands between them (separate staff VLAN), the server sees the router's address or none: registration is then refused with a clear message, and the check has to be switched off. A Wi-Fi extender that hides its clients can make several phones show the same address; the approval page warns about that.
