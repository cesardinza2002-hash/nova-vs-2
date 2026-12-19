// NOVA calendar link — runs in YOUR Google account at script.google.com.
// It returns today's events, tomorrow's first event and your unread email count as JSON.
// Your password is NOT written here. Set it in: ⚙ Project Settings > Script properties >
// add a property named NOVA_CALENDAR_KEY with your password as the value.

function doGet(e) {
  const secret = PropertiesService.getScriptProperties().getProperty('NOVA_CALENDAR_KEY');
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
    .map(ev => ({ time: ev.isAllDayEvent() ? 'ALL' : fmt(ev.getStartTime()), title: ev.getTitle() }));

  const next = cal.getEvents(end, end2)[0];
  const tomorrow = next ? (next.isAllDayEvent() ? '' : fmt(next.getStartTime()) + ' ') + next.getTitle() : '';

  let unread = null;
  try { unread = GmailApp.getInboxUnreadCount(); } catch (err) { /* Gmail not allowed */ }

  return json({ today: today, tomorrow: tomorrow, unread: unread });
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
