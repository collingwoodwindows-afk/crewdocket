/**
 * CWC Pro — Gmail bridge (Google Apps Script)
 * ============================================
 * Feeds the business inbox into the app's email hub. Runs ON Sam's Google
 * account (script.google.com), so no OAuth app, no third-party mail service,
 * no password anywhere — Google runs this next to Gmail itself.
 *
 * SETUP (one time, ~5 minutes, from collingwoodwindows@gmail.com):
 *   1. Go to https://script.google.com → New project.
 *   2. Delete the placeholder, paste this whole file.
 *   3. Fill in CWC_APP_SECRET below (same secret as the Formspree webhook).
 *   4. Run `syncInbox` once from the toolbar → grant Gmail permission.
 *   5. Triggers (clock icon) → Add trigger → syncInbox → time-driven →
 *      every 5 minutes. Done: new business email appears in CWC Pro Comms.
 *
 * WHAT IT DOES each run:
 *   • finds inbox mail from the last 2 days not yet labeled "cwc-synced"
 *   • POSTs each message to the emailInbound Cloud Function (dedupes there
 *     too, so re-sends are harmless)
 *   • labels the thread "cwc-synced" so it's never sent twice
 * It reads only — never deletes, never marks read, never replies.
 */

var ENDPOINT = 'https://us-central1-cwc-pro-34d0f.cloudfunctions.net/emailInbound';
var CWC_APP_SECRET = 'PASTE_THE_CWC_APP_SECRET_HERE';
var LABEL = 'cwc-synced';

function syncInbox() {
  if (CWC_APP_SECRET.indexOf('PASTE_') === 0) {
    throw new Error('Set CWC_APP_SECRET at the top of the script first.');
  }
  var label = GmailApp.getUserLabelByName(LABEL) || GmailApp.createLabel(LABEL);
  var threads = GmailApp.search('in:inbox newer_than:2d -label:' + LABEL, 0, 30);

  for (var i = 0; i < threads.length; i++) {
    var thread = threads[i];
    var msgs = thread.getMessages();
    var okAll = true;

    for (var j = 0; j < msgs.length; j++) {
      var msg = msgs[j];
      // Skip our own sent messages inside the thread.
      if (msg.getFrom().indexOf('collingwoodwindows@gmail.com') !== -1) continue;

      var payload = {
        messageId: msg.getId(),
        gmailThreadId: thread.getId(),
        from: msg.getFrom(),
        subject: msg.getSubject(),
        snippet: msg.getPlainBody().substring(0, 400),
        body: msg.getPlainBody().substring(0, 8000),
        receivedAt: msg.getDate().getTime()
      };

      try {
        var res = UrlFetchApp.fetch(ENDPOINT + '?key=' + encodeURIComponent(CWC_APP_SECRET), {
          method: 'post',
          contentType: 'application/json',
          payload: JSON.stringify(payload),
          muteHttpExceptions: true
        });
        if (res.getResponseCode() >= 300) {
          okAll = false;
          console.error('emailInbound ' + res.getResponseCode() + ': ' + res.getContentText());
        }
      } catch (e) {
        okAll = false;
        console.error('POST failed: ' + e);
      }
    }

    // Only label the thread when every message made it — a partial failure
    // gets retried next run (the function dedupes, so no double entries).
    if (okAll) thread.addLabel(label);
  }
}
