# Orivoclass Tv

A simple web TV station. The admin pastes a YouTube or Facebook video link and it plays live on the public TV page.

- `index.html` – public TV page (everyone sees this)
- `admin.html` – admin panel (login required)
- `firebase-config.js` – your Firebase keys
- `firestore.rules` – database security rules
- `common.js`, `style.css` – shared code and styles

## 1. Set up Firebase (free)
1. Go to https://console.firebase.google.com and create a project.
2. **Build > Firestore Database > Create database** (production mode).
3. **Build > Authentication > Get started > Email/Password > Enable**.
4. In **Authentication > Users > Add user**, create your admin email and password.
5. **Project settings > Your apps > Web (`</>`)**, register an app and copy the config into `firebase-config.js`.
6. In **Firestore > Rules**, paste the content of `firestore.rules`, replace `YOUR_ADMIN_EMAIL@example.com` with your admin email and click **Publish**.
   - Rule requires a verified email. If your admin user is not verified, either verify it in Firebase, or delete the line `&& request.auth.token.email_verified == true`.

## 2. Publish on GitHub Pages
1. Create a new GitHub repository (for example `orivoclass-tv`) and upload all files in this folder.
2. **Settings > Pages > Deploy from a branch > `main` / root > Save**.
3. Your site will be at `https://YOUR_USERNAME.github.io/orivoclass-tv/`
   - Public TV: `/index.html`
   - Admin: `/admin.html`
4. In Firebase **Authentication > Settings > Authorized domains**, add `YOUR_USERNAME.github.io`.

## Supported links
YouTube (watch, youtu.be, live, shorts, playlist, channel live) and public Facebook videos or live streams.

## Notes
- Videos start muted (browser autoplay rule). Viewers tap the speaker icon for sound.
- The Firebase config is not a secret; security comes from the Firestore rules above.
