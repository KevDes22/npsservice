// Set Script Properties: API_ORIGIN, AUTOMATION_TOKEN (same as Worker secret).
// Run processNotifications manually in staging before enabling a timed trigger.
function processNotifications() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const origin = props.getProperty('API_ORIGIN');
    const token = props.getProperty('AUTOMATION_TOKEN');
    if (!origin || !token) throw new Error('Configure script properties');
    const call = (path, data) => {
      const res = UrlFetchApp.fetch(origin + '/api/internal/jobs/' + path, {
        method: 'post', contentType: 'application/json', headers: {Authorization:'Bearer '+token},
        payload: JSON.stringify(data), muteHttpExceptions:true
      });
      if (res.getResponseCode() >= 300) throw new Error('Notification endpoint unavailable');
      return JSON.parse(res.getContentText());
    };
    const quota = MailApp.getRemainingDailyQuota();
    if (quota < 1) return;
    const jobs = call('claim',{limit:Math.min(quota,5)});
    for (const job of jobs) {
      let outcome = 'retry';
      if (MailApp.getRemainingDailyQuota() > 0) {
        try {
          const client = job.kind === 'client_ack';
          MailApp.sendEmail(job.email,
            (job.test_only ? '[TEST ONLY] ' : '') + (client ? 'NPS request received: '+job.reference : 'New NPS service enquiry: '+job.reference),
            (job.test_only ? 'This is a fictional internal delivery test. No real client enquiry is involved.\n\n' : '') + (client ? 'Thank you for contacting Networths Professional Services. Your reference is '+job.reference+'. Our team will review your request.' :
              'A new request needs review. Reference: '+job.reference+'\nStaff workspace: '+origin+'/#staff'));
          outcome = 'sent';
        } catch (_) { outcome = 'uncertain'; }
      }
      // A failure after send leaves an expired lease for human reconciliation.
      call('result',{id:job.id,token:job.token,outcome});
    }
  } finally { lock.releaseLock(); }
}
