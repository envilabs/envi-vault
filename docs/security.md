# Security

This page says what Vault protects you from, what it doesn't, and why.

## What happens if

| Attack | Result |
|---|---|
| Our database is stolen | Locked boxes only. None of them can be opened by guessing a password |
| Someone gets into your Envi account | They can sign in, but nothing opens, and they can't change or replace anything. They can ask to delete the Vault. That takes three days, every device shows it, and any device can stop it |
| Our sync server lies | It can hold back changes or lose its copy. It can't read, change or swap items, and devices send back what it lost |
| Someone finds your unlocked device | They can read your items until it locks. Secret phrases, exports, new devices and a new master password each need the master password again |
| A flaw in the page while Vault is open | It could read ordinary items. Secret phrases need the master password |
| Our web server sends you bad code | **It could take what you type or open.** See below |
| A bad program or extension on your device | It could take what you type or open |
| You lose your devices and your recovery key | Nobody can open your Vault again, and neither can we |

## Keys

- The **vault key** is 32 random bytes made on your first device. It locks every item with XChaCha20-Poly1305, a 24-byte
  random nonce each time. Each box is bound to its own id and version, so a server can't swap two of them or pass an old
  one off as new. Boxes are padded to steps of 512 bytes.
- The **phrase key** is another 32 random bytes. It locks the words of secret phrases a second time.
- The **master password** opens both keys on your device, through Argon2id with 64 MB and 3 rounds. This locked copy of the
  keys travels to your other devices only inside a box locked with the vault key, so the server never has anything to
  guess your password with.
- The **recovery key** is 120 random bits. The server keeps one box with both keys that only the recovery key opens.
- A **passkey** can open the vault key on one device. It never opens the phrase key.

To change anything on the server, a device also proves that it has the vault key. A sign-in alone is not enough.

## What a new master password does and doesn't do

It replaces the old one on your devices the next time they open and sync. It doesn't make new vault keys. If someone copied
the storage of one of your devices *and* knew the old password, a new password doesn't lock them out of what they copied.
In that case, change the passwords inside the Vault too.

## The problem with websites

An installed app is checked once and stays the same until it is updated. A website's code comes from its server each time,
so you trust that server each time. Every password manager on the web has this problem. We do these things about it:

- Vault has an address of its own that serves only the app. No analytics, ads, support chat or anything else from outside.
- The browser refuses to run or contact anything but Vault's own files (Content Security Policy and Trusted Types).
- The core runs in a worker, away from the page. Values reach the page one at a time, when you ask to see or copy one.
- The code is public. Building it on Linux x64 gives exactly the files we publish, so anyone can compare.
- Every release has a list of its files, signed with a key that isn't on any server.
- A GitHub Action compares the live website with that list every hour.

The last one can't see bad code that is sent to one chosen person. Nothing on the web can fully rule that out today.
Installing Vault on your home screen doesn't change this: it is the same code.

For large amounts of cryptocurrency, use a hardware wallet and keep its words on paper.

## Smaller limits

- Vault asks the browser to clear a copied password after 30 seconds. Browsers only allow that while Vault is in front, so
  otherwise it happens when you come back. Other apps can read the clipboard until then.
- Browsers don't let a page wipe every trace of a value from memory. Closing the tab does more than locking.
- The server can see your email address, how many items you have, roughly how large they are and when they change.
- We add up how many vaults and items there are in all, to see how Vault grows. That count never says whose they are.
- There has been no outside audit yet.
