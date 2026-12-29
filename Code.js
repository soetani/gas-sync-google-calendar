// README https://github.com/soetani/gas-sync-google-calendar
// [REQUIRED] Email address of the calendar which can be managed by your Google account.
//            No modification needed to sync with your default calendar.
const HOST_ID = CalendarApp.getDefaultCalendar().getId();
// [REQUIRED] Array of email address(es) to sync with your calendar
const GUEST_IDS = ['my-second-account@example.com'];
if (GUEST_IDS.some(email => /@example\.com$/i.test(email))) {
  throw new Error('Please set GUEST_IDS to your actual email address. Emails with @example.com are not allowed.');
}
// [OPTIONAL] Set true ONLY on the sub account (the one whose GUEST_IDS is your main account) to always follow the response
//            status of the main account when the statuses of the two accounts differ. Do not set true on both accounts.
//            When false (default), a warning is notified when they differ, as before.
const PREFER_GUEST_STATUS = false;
// [REQUIRED] Date range to sync calendar. When MIN is -1 and MAX is 30, they mean events from yesterday to 30 days from today will be synced.
const MIN_SYNC_DATE = getRelativeDate(-1);
const MAX_SYNC_DATE = getRelativeDate(30);
// [OPTIONAL] Slack Incoming Webhook to notify warnings to Slack channel. If empty, warnings to be notified to your email address
const SLACK_INCOMING_WEBHOOK = '';
// [DO NOT UPDATE]
const CALENDAR_IDS = [HOST_ID, GUEST_IDS].flat();

function init() {
  ScriptApp.getProjectTriggers().forEach(trigger => ScriptApp.deleteTrigger(trigger));
  fullSync();
  ScriptApp.newTrigger('sync').timeBased().everyMinutes(5).create();
  oneShotSyncInInit();
}

function oneShotSyncInInit() {
  const DAYS_LOOKBACK = 60;
  const MIN_DATE = getRelativeDate(-DAYS_LOOKBACK);
  const MAX_DATE = getRelativeDate(0);

  const listOpts = {
    timeMin: MIN_DATE.toISOString(),
    timeMax: MAX_DATE.toISOString(),
    singleEvents: true,
    maxResults: 5000
  };

  const parentIdSet = new Set();

  let pageToken, events;
  do {
    listOpts.pageToken = pageToken;
    events = Calendar.Events.list(HOST_ID, listOpts);

    if (events.items && events.items.length) {
      events.items.forEach(ev => {
        if (ev.recurringEventId) parentIdSet.add(ev.recurringEventId);
      });
    }
    pageToken = events.nextPageToken;
  } while (pageToken);

  Logger.log(`Number of target parent events: ${parentIdSet.size}`);

  // Fetch parent events and add invitations
  for (const parentId of parentIdSet) {
    try {
      const parent = Calendar.Events.get(HOST_ID, parentId);
      if (parent.eventType === 'default' && inviteAttendees(parent)) {
        Calendar.Events.update(
          parent,
          HOST_ID,
          parent.id,
          { sendUpdates: 'none' }
        );
        Logger.log(`Added invitation: ${parent.summary}`);
      }
    } catch (e) {
      Logger.log(`Failed to get and update event (id: ${parentId}): ${e.message}`)
    }
  }

  Logger.log('oneShotSyncRecentRecurringParents completed');
}

function fullSync() {
  PropertiesService.getUserProperties().deleteProperty('syncToken');
  sync();
}

function sync() {
  const properties = PropertiesService.getUserProperties();
  const syncToken = properties.getProperty('syncToken');
  let events;
  let pageToken;
  const allEvents = [];

  const options = { maxResults: 100 };
  if (syncToken) options.syncToken = syncToken;
  else options.timeMin = MIN_SYNC_DATE.toISOString();

  do {
    try {
      options.pageToken = pageToken;
      events = Calendar.Events.list(HOST_ID, options);
    } catch (e) {
      if (e.message.includes('Sync token is no longer valid, a full sync is required.')) {
        fullSync();
        return;
      } else {
        throw new Error(e.message);
      }
    }

    if (events.items && events.items.length > 0) allEvents.push(...events.items);
    pageToken = events.nextPageToken;
  } while (pageToken);

  // The API does not return events in chronological order, so sort them to process from the nearest one
  allEvents.sort((a, b) => {
    const timeA = getStartTime(a);
    const timeB = getStartTime(b);
    return timeA === timeB ? 0 : (timeA < timeB ? -1 : 1);
  });
  allEvents.forEach(event => syncEvent(event));

  properties.setProperty('syncToken', events.nextSyncToken);
}

// Start time in milliseconds. Events without start (e.g. cancelled ones) are processed last
function getStartTime(event) {
  if (!event.start) return Infinity;
  return new Date(event.start.date || event.start.dateTime).getTime();
}

function getRelativeDate(daysOffset) {
  let date = new Date();
  date.setDate(date.getDate() + daysOffset);
  return date;
}

function syncEvent(event) {
  // Out of office events cannot have attendees, so they are copied to regular events that invite the guests
  if (event.status === 'cancelled') {
    // Cancelled events have no eventType, so try removing the copy (ignored if there is none), then fall through to the usual return
    // Exceptions of recurring events never have a copy, so they are skipped
    if (!event.recurringEventId) removeOutOfOfficeCopy(event);
  }
  if (event.status !== 'cancelled' && event.eventType === 'outOfOffice') {
    copyOutOfOffice(event);
    return;
  }
  if (event.status === 'cancelled' || event.eventType !== 'default') return;
  const start = event.start.date ? new Date(event.start.date) : new Date(event.start.dateTime);
  if (start < MIN_SYNC_DATE || start > MAX_SYNC_DATE) return;

  const isOrganizer = event.organizer && event.organizer.email === HOST_ID;
  if (!isOrganizer && event.guestsCanInviteOthers === false) {
    Logger.log(`Skipped (no permission to invite): ${getSummaryForLog(event)}`);
    return;
  }
  
  const attendeesInvited = inviteAttendees(event);
  const responseStatusSynced = syncResponseStatus(event);
  if (attendeesInvited || responseStatusSynced) {
    Calendar.Events.update(event, HOST_ID, event.id, { sendUpdates: 'none' });
  }
}

// Add attendee(s) to the event when needed. Return true when the event is modified
function inviteAttendees(event) {
  if (!event.attendees) {
    event.attendees = GUEST_IDS.map(email => ({ email: email }));
    if (event.organizer.email === HOST_ID) event.attendees.push({ email: HOST_ID, responseStatus: 'accepted' });
    else event.attendees.push({ email: HOST_ID });

    Logger.log(`Inviting attendee(s): ${getSummaryForLog(event)}`);
    return true; // Event is modified
  }

  const attendeesEmailArray = event.attendees.map(attendees => attendees.email);
  const additionalAttendees = CALENDAR_IDS.filter(email => !attendeesEmailArray.includes(email)).map(email => ({ email: email }));
  if (additionalAttendees.length > 0) {
    event.attendees = event.attendees.concat(additionalAttendees);
    Logger.log(`Inviting attendee(s): ${getSummaryForLog(event)}`);
    return true; // Event is modified
  }

  Logger.log(`No invitation needed: ${getSummaryForLog(event)}`);
  return false; // Event is not modified
}

// Sync status of the event when needed. Return true when the event is modified
function syncResponseStatus(event) {
  const attendeesStatus = event.attendees.filter(attendee => (
    GUEST_IDS.includes(attendee.email) && attendee.responseStatus && attendee.responseStatus !== 'needsAction'
  )).map(attendee => attendee.responseStatus);
  const myStatus = event.attendees.filter(attendee => attendee.email === HOST_ID)[0].responseStatus;
  const isAllStatusEqual = attendeesStatus.every(status => status === attendeesStatus[0]);

  if (attendeesStatus.length > 0 && isAllStatusEqual && (myStatus === 'needsAction' || !myStatus)) {
    event.attendees = event.attendees.map(attendee => {
      if (attendee.email === HOST_ID) attendee.responseStatus = attendeesStatus[0];
      return attendee;
    });
    Logger.log(`Syncing status: ${getSummaryForLog(event)}`);
    return true; // Event is modified
  } else if (!isAllStatusEqual || (attendeesStatus.length > 0 && attendeesStatus[0] !== myStatus)) {
    if (PREFER_GUEST_STATUS && isAllStatusEqual) {
      // Only when PREFER_GUEST_STATUS is true: follow the other account instead of warning
      setMyStatus(event, attendeesStatus[0]);
      Logger.log(`Syncing status (following the other account): ${getSummaryForLog(event)}`);
      return true; // Event is modified
    }
    warn(`Calendar sync failed: ${getSummaryForLog(event)}`);
    Logger.log(`Syncing status failed: ${getSummaryForLog(event)}`);
  } else {
    Logger.log(`Status already synced: ${getSummaryForLog(event)}`);
  }
  return false; // Event is not mofidied
}

// Set the response status of HOST_ID
function setMyStatus(event, status) {
  event.attendees = event.attendees.map(attendee => {
    if (attendee.email === HOST_ID) attendee.responseStatus = status;
    return attendee;
  });
}

// Out of office events cannot have attendees, and calendars cannot be shared across the organizations in detail.
// So for each of its own out of office events, the script creates a regular event "[Out of office] ..." in its own
// calendar. The guest(s) are invited and the responses are synced by the same flow as the other events.
// The copy is created, updated and removed together with its source event.

// Event id of the copy. Deterministic (hex of the source id) so no mapping needs to be stored.
// Calendar event ids only accept a-v and 0-9, and hex digits satisfy it.
function getOutOfOfficeCopyId(event) {
  const hex = event.id.split('').map(c => c.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  return `ooo${hex}`;
}

// Create the regular event of an out of office, or update it when it already exists. Failures are only reported (warn).
function copyOutOfOffice(event) {
  if (event.recurringEventId) {
    Logger.log(`Skipping an exception of recurring out of office: ${getSummaryForLog(event)}`);
    return;
  }
  const start = event.start.date ? new Date(event.start.date) : new Date(event.start.dateTime);
  if (start < MIN_SYNC_DATE || start > MAX_SYNC_DATE) return;

  const copyId = getOutOfOfficeCopyId(event);
  const body = {
    summary: `[Out of office] ${event.summary || ''}`.trim(),
    description: event.description,
    start: event.start,
    end: event.end,
    recurrence: event.recurrence,
  };
  try {
    try {
      Calendar.Events.insert(Object.assign({ id: copyId, transparency: 'opaque' }, body), HOST_ID, { sendUpdates: 'none' });
      Logger.log(`Created out of office event: ${getSummaryForLog(event)}`);
    } catch (e) {
      if (!/already exists/i.test(e.message)) throw e;
      // The copy already exists. patch keeps the attendees that were invited by the usual flow.
      Calendar.Events.patch(Object.assign({ status: 'confirmed' }, body), HOST_ID, copyId, { sendUpdates: 'none' });
      Logger.log(`Updated out of office event: ${getSummaryForLog(event)}`);
    }
  } catch (e) {
    warn(`Out of office copy failed: ${getSummaryForLog(event)} (${e.message})`);
    Logger.log(`Out of office copy failed: ${getSummaryForLog(event)} (${e.message})`);
  }
}

// Remove the copy of a cancelled event. A cancelled event has no event type, so this is tried for every cancelled
// event. Most of them have no copy ("not found"), which is ignored.
function removeOutOfOfficeCopy(event) {
  try {
    Calendar.Events.remove(HOST_ID, getOutOfOfficeCopyId(event), { sendUpdates: 'all' });
    Logger.log(`Removed out of office event of the cancelled event: ${event.id}`);
  } catch (e) {
    if (/not found|deleted|gone/i.test(e.message)) return;
    warn(`Out of office event removal failed: ${event.id} (${e.message})`);
    Logger.log(`Out of office event removal failed: ${event.id} (${e.message})`);
  }
}

function getSummaryForLog(event) {
  let start = event.start.date ? new Date(event.start.date).toLocaleDateString() : new Date(event.start.dateTime).toLocaleString();
  return `${event.summary} (${start})`;
}

function warn(message) {
  if (SLACK_INCOMING_WEBHOOK) {
    // Send message to Slack if webhook is provided
    const data = { text: `Warning: ${message}` };
    const options = { method: 'post', contentType: 'application/json', payload: JSON.stringify(data) };
    UrlFetchApp.fetch(SLACK_INCOMING_WEBHOOK, options);
  } else {
    // Send email if webhook is not provided
    const email = CalendarApp.getDefaultCalendar().getId();
    GmailApp.sendEmail(email, 'Warning: Google Calendar Sync', `Warning: ${message}`);
  }
}
