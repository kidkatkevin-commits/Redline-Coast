# Redline Coast for Android

The app shows the `index.html` from the root of this repository in a full-screen web view. The build copies it in and swaps the two web downloads (fonts and PeerJS) for packaged copies, so solo races work offline. There is no second copy of the game to maintain. If those two tags in `index.html` change, the build stops with a message; if the PeerJS version changes, update `app/src/main/assets/lib` too.

## Build

You need JDK 17 or newer and the Android SDK with platform 36 (Android Studio installs both). Open this folder in Android Studio, or run:

```
./gradlew assembleDebug    # app/build/outputs/apk/debug/app-debug.apk, to try on a phone
./gradlew bundleRelease    # app/build/outputs/bundle/release/app-release.aab, to upload to Google Play
```

## Sign a release

Google Play only accepts signed bundles. Make an upload key once, and keep it and its password somewhere safe and out of Git:

```
keytool -genkeypair -v -keystore upload.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000
```

Then create `android/keystore.properties` (ignored by Git):

```
storeFile=upload.jks
storePassword=...
keyAlias=upload
keyPassword=...
```

## Before each upload

- Raise `versionCode` in `app/build.gradle`. Google Play refuses a number it has already seen.
- The application ID, `io.github.kidkatkevincommits.redlinecoast`, can never change after the first upload.

[store/listing.md](store/listing.md) has the store text and the answers for the Play Console forms. The images are next to it.
