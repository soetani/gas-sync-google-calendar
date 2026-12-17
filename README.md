# Google Apps Script to Sync Google Calendar

## What's this?

This GAS allows you to sync events of Google Calendar.

e.g. You have `a@gmail.com` and `b@gmail.com`

**`a@gmail.com`**

- Fetch events of `a@gmail.com`
- Check guests of each event
- If `b@gmail.com` is not invited to the event, the script invites `b@gmail.com`
- If `b@gmail.com` is already invited and has set a YES/NO status, the script updates the status of `a@gmail.com`
- If `a@gmail.com` and `b@gmail.com` have opposite statuses, the script notifies Slack

**`b@gmail.com`**

- Fetch events of `b@gmail.com`
- Check guests of each event
- If `a@gmail.com` is not invited to the event, the script invites `a@gmail.com`
- If `a@gmail.com` is already invited and has set a YES/NO status, the script updates the status of `b@gmail.com`
- If `a@gmail.com` and `b@gmail.com` have opposite statuses, the script notifies Slack

### Prefer the main account's status

By default, when the statuses differ, the script only notifies a warning. If you mainly use one account (the main account), set `PREFER_GUEST_STATUS` to `true` **only on the other (sub) account**, the one whose `GUEST_IDS` is the main account. The sub account then always follows the status of the main account when they differ. Nothing changes unless you set it. Do not set `true` on both accounts.

### Out of office

Out of office events cannot have guests, so the script creates an `[Out of office] <title>` event in your calendar for each of your out of office events. The guests are invited in the same way as the other events. Run `fullSync()` once to copy the existing ones. The title and description are shared with the guests even if the original is private. Exceptions of a recurring out of office are not copied.

## How to use

**IT IS REQUIRED TO EXECUTE THE SCRIPT ON BOTH ACCOUNTS TO SYNC EVENTS.**

### Set up a variable

To execute the GAS, please configure `GUEST_IDS`. The other settings are optional.

- `GUEST_IDS`: Email address(es) that you want to invite as guests for your events.
- `PREFER_GUEST_STATUS` (optional, default `false`): `true` only on the sub account to always follow the status of the main account.

### Add Calendar Service

Click `Services` on the sidebar of the Google Apps Script Editor, and add `Google Calendar API (Version v3)`.

### Initialize Script

You may simply run the `init` method from the editor. It will sync your calendar and create a trigger that runs the script every 5 minutes.
