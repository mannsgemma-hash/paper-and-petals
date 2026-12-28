# Meta (Facebook and Instagram) ad measurement

The app includes Meta's iOS SDK so app-install campaigns can see which installs
and purchases came from an ad. Meta app: **Paper & Petals Scrapbook**, App ID
`1546247563980565`. App Store ID: `6780683198`.

It's a native module, so changes to its settings in `app.json` need a new EAS
build. The code is in `src/lib/metaAds.ts`.

## What gets sent

| Event in Meta | When | Value |
|---|---|---|
| App install, app launch | Logged by the SDK itself | – |
| `FirstJournalCreated` | First time someone starts a journal by picking a cover | – |
| `FirstPageCreated` | First time any page has something on it | – |
| Start trial (`StartTrial`) | Studio started with the 7-day free trial | 0 |
| Subscribe (`Subscribe`) | Studio paid for: straight away, or on the first launch after a trial turns into a payment | Plan price |
| Purchase (`fb_mobile_purchase`) | A collection is bought | Price paid |

- Every new install already has one journal, so many people decorate that one
  and never trigger `FirstJournalCreated`. `FirstPageCreated` is the better sign
  that someone has got going.
- People who had the app before this build trigger each "first" once more, so
  the first couple of weeks will read slightly high.
- Restoring purchases, or re-buying something already owned, sends nothing.
- Renewals aren't sent. The app can't see them while it's closed.
- Names, emails, photos and journal content are never sent.
- Settings > "Usage analytics & ad measurement" turns all of this off.

## Settings to check in Meta

1. **Turn off "Log in-app events automatically (iOS)"** in the Meta app:
   Settings > Basic > iOS. The app already reports purchases, so leaving it on
   can count each sale twice.
2. **Leave Automatic Advanced Matching off** for the app in Events Manager. It
   collects contact details such as email, which the privacy policy says Meta
   never gets.
3. In the same iOS section, check the bundle ID is `com.paperandpetals.app` and
   the App Store ID is `6780683198`.
4. Don't also switch on RevenueCat's Meta Ads integration without removing the
   purchase events here, or sales are counted twice.

## Checking it works

**Never delete the app to get a "fresh" install on a device with journals on
it.** Journals live only on the device and are deleted with the app.

1. Install the build from TestFlight, open it, and answer the tracking question.
2. Start a journal, put a piece on a page, then go to the Home Screen and back.
   Events are sent in batches, and leaving the app usually sends them.
3. In [Events Manager](https://www.facebook.com/events_manager2), pick Paper &
   Petals Scrapbook and look for the launch event and the two "first" events.
   Test Events shows them within minutes; the Overview tab can take longer.
4. Buying a collection on TestFlight is free and should show as a Purchase.
5. Reopen the draft campaign in Ads Manager and see whether the iOS 14+ warning
   has gone. Meta may want data from the live App Store version first.
