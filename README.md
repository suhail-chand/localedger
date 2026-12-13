# Localedger

Track your finances privately with Localedger, a local-first personal finance tracker with Google Drive sync and backup support.

## Development

```sh
npm install
npm run dev
```

## Quality gates

```sh
npm run typecheck
npm run lint
npm run test
npm run build
```

## Google Drive Client ID

Google Drive sync is optional. Localedger uses only the
`https://www.googleapis.com/auth/drive.appdata` scope and keeps Google access
tokens in memory.

1. Create or select a Google Cloud project.
2. Enable the Google Drive API.
3. Configure the OAuth consent screen and publish it to **In production**.
4. Create an OAuth **Web application** Client ID.
5. Add this app's exact origin to **Authorized JavaScript origins**. For local
   development this is usually `http://localhost:5173`; on GitHub Pages use
   `https://<github-user>.github.io`.
6. Enter the Client ID ending in `.apps.googleusercontent.com` in Localedger's
   Google Drive setup screen.

If Google reports `origin_mismatch`, verify that the current URL exactly
matches one of the authorized JavaScript origins, including protocol and port.

Localedger never receives or stores a client secret or refresh token. The
Client ID is stored only in this browser's device settings. Drive sync stores
app data in the private `appDataFolder`; it is not used for analytics or any
other network service.

Once Drive is connected, Localedger syncs on app open, when the page is hidden,
and when **Sync now** is selected. Sync is local-first: failed uploads and
network outages leave IndexedDB data intact. When both this device and Drive
already contain data, Localedger summarizes both sides and requires
confirmation before merging. Local and remote snapshots are kept before the
merge, and corrupt or incompatible remote files stop the sync commit without
being overwritten.
