// NOVA calendar and email link — runs in YOUR Google account at script.google.com.
// It returns today's events, tomorrow's first event and your unread email count as JSON.
// You do not need to change anything in this code. Never write your calendar password here:
// set it in ⚙ Project Settings > Script properties > add a property named NOVA_CALENDAR_KEY
// with your calendar password as the value.
//
// Optional: to see who your unread emails are from in the Alerts app, add a second property
// named NOVA_SHOW_EMAIL with the value yes. Until then only the number of unread emails is sent.
// Turn it on only with a calendar password that has never been on GitHub or in a chat.

function doGet(e) {
  const props = PropertiesService.getScriptProperties();
  const secret = props.getProperty('NOVA_CALENDAR_KEY');
  if (!secret || !e || !e.parameter || e.parameter.key !== secret) {
    return json({ error: 'wrong key' });
  }
  const tz = Session.getScriptTimeZone();
  const now = new Date();
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const end = new Date(start); end.setDate(end.getDate() + 1);
  const end2 = new Date(end); end2.setDate(end2.getDate() + 1);

  const cal = CalendarApp.getDefaultCalendar();
  const fmt = d => Utilities.formatDate(d, tz, 'HH:mm');

  const today = cal.getEvents(start, end)
    .filter(ev => ev.isAllDayEvent() || ev.getEndTime() > now)
    // Began yesterday and still going (a night shift): 00:00, or it would look like it is yet to come.
    .map(ev => ({ time: ev.isAllDayEvent() ? 'ALL' : ev.getStartTime() < start ? '00:00' : fmt(ev.getStartTime()), title: ev.getTitle() }));

  // Skips what only runs on past midnight from today.
  const next = cal.getEvents(end, end2).filter(ev => ev.isAllDayEvent() || ev.getStartTime() >= end)[0];
  const tomorrow = next ? (next.isAllDayEvent() ? '' : fmt(next.getStartTime()) + ' ') + next.getTitle() : '';

  let unread = null;
  try { unread = GmailApp.getInboxUnreadCount(); } catch (err) { /* Gmail not allowed */ }

  let emails = [];
  if (props.getProperty('NOVA_SHOW_EMAIL') === 'yes') {
    try {
      emails = GmailApp.search('in:inbox is:unread newer_than:7d', 0, 8).map(t => {
        const all = t.getMessages();
        const m = all.filter(x => x.isUnread()).pop() || all[all.length - 1];
        return {
          from: m.getFrom().replace(/\s*<.*>$/, '').replace(/"/g, '') || m.getFrom().replace(/[<>]/g, ''),
          subject: m.getSubject() || '(no subject)',
          text: m.getPlainBody().replace(/\s+/g, ' ').trim().slice(0, 300),
          time: Utilities.formatDate(m.getDate(), tz, 'dd MMM HH:mm'),
        };
      });
    } catch (err) { /* Gmail not allowed */ }
  }

  return json({ today: today, tomorrow: tomorrow, unread: unread, emails: emails });
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
