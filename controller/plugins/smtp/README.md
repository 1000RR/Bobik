# Email alerts

Emails logged events. Which events are sent is set by the profiles in `alarmconstants.py`.
How and to whom is set by `smtp-config.json` in the `controller/config` directory:

- `method`: `gmail` (Gmail API, token that can only send) or `smtp` (any mail server, password)
- `to`, `cc`, `bcc`: lists of addresses. Any can be empty, but not all three
- `batchSeconds`: 0 emails every event on its own, up to 60 collects events into one email

Alarms have the subject `ALARM <name> <address>` and the line `ALARM: <name> <address> triggered at <time>`.
Triggers without an alarm look the same, with `TRIGGER` instead of `ALARM`.
Names come from `DEVICE_DICTIONARY` in `alarmconstants.py`. A device that isn't listed there shows only its address.

An alarm profile in `config/alarmProfiles.json` can also pick the email profile, by its `id` in `alarmconstants.py`:

```json
"name": "Away",
"smtpProfileId": 2,
```

Setting that alarm profile then switches the emails too. They can still be changed by hand afterwards,
until the next alarm profile with an `smtpProfileId` is set. Without one, the emails stay as they are.

Restart the controller after changing any of these files. Problems are shown in the UI under Advanced > Email Alerts.

## Gmail setup

Do this signed in to Google as the account that **sends** the emails. Menu names may differ slightly.

1. In [Google Cloud Console](https://console.cloud.google.com/) create a project.
2. APIs & Services > Library: enable **Gmail API**.
3. Google Auth Platform (OAuth consent screen): set it up with audience **External**.
   Under Data Access add only the scope `https://www.googleapis.com/auth/gmail.send`.
4. Audience: press **Publish app**, so the status is "In production".
   If left in "Testing", the token stops working after 7 days.
5. Clients: create an OAuth client of type **Desktop app** and download its JSON file right away,
   as the secret may not be shown again.
6. In the `controller` directory, on a computer with a browser, run:

   ```bash
   python3 -m plugins.smtp.gmail ~/Downloads/client_secret_XXXX.json
   ```

   Sign in as the sending account. The "unverified app" warning is about your own app: continue.
   This creates `config/gmail-token.json`.
7. In `config`, copy `smtp-config.gmail.example.json` to `smtp-config.json`, and fill in `from` (the sending
   account) and the recipients.
8. Set `SMTP_CONFIG=controller/config/smtp-config.json` in `deploy.conf`, then run `./deploy.sh --config`. It sends
   both files. Without the script: copy them to `controller/config` on the Raspberry Pi and restart the controller.
9. Delete the downloaded client file. Its contents are now in `gmail-token.json`.

`gmail-token.json` allows sending email as that account, so keep it private. Git ignores it.
To cut off access, remove the app at <https://myaccount.google.com/connections>.
Changing the account's password also stops the token: repeat step 6 to get a new one.
The controller renews the token daily, as Google drops tokens that are unused for 6 months.
