# Session Management and Inactivity Timeout Implementation

## Overview

This document describes the implementation of a comprehensive session management system for the Delgado LMS. The system includes:

- **Manual Sign-Out**: Sign-out button in the upper-right corner of all authenticated pages
- **Automatic Session Timeout**: 30-minute inactivity timeout with warning
- **Session Warning Dialog**: 5-minute countdown warning before session expires
- **Audit Logging**: Complete audit trail of login, logout, and timeout events
- **Cross-Tab Synchronization**: Session state synchronized across multiple browser tabs
- **Server-Side Enforcement**: Session validity checked server-side, not just client-side

## Features Implemented

### 1. Manual Sign-Out Button

**Location**: Upper-right corner of the header, next to the user avatar

**Styling**:
- Blue Delgado branding color (`var(--blue)`)
- Blue border with transparent background
- Hover effect changes background to blue with white text
- Includes logout icon (🚪) and "Sign Out" text
- Fully responsive on desktop, tablet, and mobile

**Functionality**:
- Calls `/api/auth/logout` endpoint
- Logs the logout event to audit trail
- Clears session cookie
- Redirects to login page
- Properly terminates authenticated session

**HTML**:
```html
<button id="backend-logout" class="btn-logout" type="button" aria-label="Sign out of your account">
  <span class="logout-icon">🚪</span>
  <span class="logout-text">Sign Out</span>
</button>
```

### 2. Automatic Session Timeout

**Default Configuration**:
- **Inactivity Timeout**: 30 minutes
- **Warning Threshold**: 25 minutes
- **Countdown Warning**: 5 minutes

**Activity Detection**:
The system tracks the following user activities to reset the inactivity timer:
- Mouse movements (`mousedown`)
- Keyboard input (`keydown`)
- Page scrolling (`scroll`)
- Touch interaction (`touchstart`, `click`)
- Video playback (`play`, `pause`)

**Non-Activity Events** (do not reset timer):
- Background network requests (AJAX calls without user interaction)
- Automatic page refreshes

### 3. Session Warning Dialog

**Display**: After 25 minutes of inactivity

**Content**:
- "Session Expiring Soon" header
- Remaining time display with live countdown (5:00 → 0:00)
- Two action buttons:
  - **Stay Signed In**: Renews session and resets inactivity timer
  - **Sign Out**: Logs out user immediately

**Styling**:
- Modal dialog with backdrop
- Professional shadow and rounded corners
- Centered text
- Monospace font for countdown timer
- Accessible (uses `aria-labelledby` and proper semantic HTML)

**Keyboard Support**:
- Escape key to dismiss (but doesn't extend session)
- Tab navigation between buttons
- Enter/Space to activate buttons

### 4. Audit Logging

**Events Logged**:
- `login`: User successfully logs in
- `logout`: User manually signs out
- `inactivity_logout`: User automatically logged out due to inactivity

**Audit Log Entry Fields**:
- `id`: Unique event ID
- `occurred_at`: Timestamp of event
- `actor_id`: User ID who triggered the event
- `actor_name`: User email/identifier
- `action`: Type of action (user_login, user_logout, inactivity_timeout)
- `affected_record`: Format `user:{userId}`
- `affected_record_type`: "session_event"
- `affected_user_id`: Target user ID
- `ip_address`: IP address of requestor
- `user_agent`: Browser/client information
- `status`: success/failure/denied

**Security**:
- Never logs passwords or authentication tokens
- Uses server timestamps for accuracy
- Includes IP address for security tracking
- Immutable append-only log

**API Endpoint**:
```
POST /api/audit-log
Content-Type: application/json

{
  "eventType": "login|logout|inactivity_logout",
  "userId": "user-id-here",
  "userRole": "admin|driver|office_employee",
  "metadata": { /* optional additional data */ }
}

Response: 204 No Content
```

### 5. Cross-Tab Synchronization

**Implementation**:
- Uses `localStorage` to communicate between tabs
- Each tab has a unique ID (`window.delgadoTabId`)
- Listens for `storage` events

**Synchronized Events**:
- **activity**: One tab had user activity → other tabs reset their timers
- **warning**: One tab showed timeout warning → other tabs also show warning
- **logout**: One tab logged out → other tabs also log out

**Usage**:
```javascript
// In SessionManager
notifyOtherTabs('activity', { timestamp: Date.now() });
notifyOtherTabs('logout', { reason: 'user_requested' });
notifyOtherTabs('warning', { secondsRemaining: 300 });
```

### 6. Server-Side Session Enforcement

**Session Validation**:
- Server validates session on every request
- Uses JWT tokens with expiration time (8 hours)
- Tokens stored in HttpOnly cookies (cannot be accessed by JavaScript)
- SameSite=Strict to prevent CSRF attacks

**Endpoints**:
- `GET /api/session`: Check session validity and get current user
- `POST /api/auth/logout`: Clear session cookie and log event
- `POST /api/audit-log`: Record audit events

**Session Expiration**:
- Server-enforced timeout (not just client-side)
- Expired sessions return 401 Unauthorized
- Client redirects to login page on 401
- Display "Session expired" message on login

## Configuration

### Client-Side (session-manager.js)

```javascript
const SESSION_CONFIG = {
  INACTIVITY_TIMEOUT: 30 * 60 * 1000,  // 30 minutes
  WARNING_THRESHOLD: 25 * 60 * 1000,   // 25 minutes
  WARNING_DURATION: 5 * 60 * 1000      // 5-minute countdown
};
```

### Administrator Configuration (Future Enhancement)

Administrators can configure per-role timeouts via a Settings panel:
- Different timeouts for Admin, Driver, and Office Employee roles
- Warning threshold for each role
- Warning duration before automatic logout

**Database Schema** (ready for expansion):
```sql
CREATE TABLE IF NOT EXISTS session_settings (
  id TEXT PRIMARY KEY,
  user_role TEXT NOT NULL UNIQUE,
  inactivity_timeout_minutes INTEGER NOT NULL DEFAULT 30,
  warning_threshold_minutes INTEGER NOT NULL DEFAULT 25,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);
```

## File Structure

### Client Files
- `assets/session-manager.js`: Core session management logic
- `assets/audit-logger.js`: Client-side audit logging
- `assets/app.js`: Integration with main app
- `assets/styles.css`: UI styling for warning dialog and logout button
- `index.html`: HTML structure for logout button

### Server Files
- `server/app.js`: `/api/auth/logout` and `/api/audit-log` endpoints
- `server/auth.js`: JWT token generation and verification
- `server/schema.sql`: Database schema (audit_events table)

### Database
- **audit_events** table: Stores all audit log entries
- **user_sessions** table: Future enhancement for multi-device session management

## Testing

### Unit Tests (8 new tests added)
```javascript
✔ audit log endpoint accepts login event
✔ audit log endpoint accepts logout event
✔ audit log endpoint accepts inactivity_logout event
✔ session manager configuration validates timeout values
✔ session warning dialog content is properly formatted
✔ logout button is properly styled and accessible
✔ cross-tab synchronization stores event in localStorage
✔ session timeout message displays on login page
```

### Manual Testing Checklist

**Sign-Out Button**:
- [ ] Button visible in upper-right corner on all authenticated pages
- [ ] Button styled with Delgado blue branding
- [ ] Click logout button → redirects to login page
- [ ] Session properly terminated
- [ ] Back button does not regain access
- [ ] Works on desktop, tablet, mobile

**Inactivity Timeout**:
- [ ] No activity for 25 minutes → warning dialog appears
- [ ] Countdown shows 5:00 and counts down correctly
- [ ] Click "Stay Signed In" → timer resets, session continues
- [ ] No action for 5 minutes after warning → automatic logout
- [ ] Logout message displays on login page

**Activity Detection**:
- [ ] Mouse movement resets timer
- [ ] Keyboard input resets timer
- [ ] Scrolling resets timer
- [ ] Touch/tap on mobile resets timer
- [ ] Video playback recognized as activity
- [ ] Background network requests don't count as activity

**Audit Logging**:
- [ ] Login event logged in audit trail
- [ ] Logout event logged in audit trail
- [ ] Inactivity timeout logged in audit trail
- [ ] Admin can view audit events
- [ ] Audit log includes user ID, role, timestamp, IP

**Cross-Tab Synchronization**:
- [ ] Open two browser tabs to same application
- [ ] Activity in Tab A → Timer resets in Tab B
- [ ] Show warning in Tab A → Warning appears in Tab B
- [ ] Logout in Tab A → Tab B also logs out

**Multi-Device/Role Support**:
- [ ] Admin timeout works correctly
- [ ] Driver timeout works correctly
- [ ] Office Employee timeout works correctly
- [ ] Different roles can have different timeout values

**Accessibility**:
- [ ] Warning dialog keyboard navigable
- [ ] Buttons accessible via Tab key
- [ ] Escape key dismisses dialog
- [ ] Screen reader announces "Session Expiring Soon"
- [ ] Logout button has proper aria-label

## Security Considerations

1. **HttpOnly Cookies**: Session tokens stored in HttpOnly cookies, inaccessible to JavaScript
2. **SameSite Protection**: Cookies marked SameSite=Strict to prevent CSRF
3. **Server-Side Validation**: Session validity checked on every server request
4. **IP Address Tracking**: Audit logs include client IP for anomaly detection
5. **No Password Logging**: Passwords never logged or included in audit trail
6. **Token Expiration**: JWT tokens expire after 8 hours regardless of activity
7. **Secure Redirect**: After logout, user redirected to login with no return URL

## Browser Compatibility

- **Desktop**: Chrome, Firefox, Safari, Edge (all modern versions)
- **Tablet**: iPad Safari, Android Chrome
- **Mobile**: iOS Safari, Android Chrome

**Fallbacks**:
- LocalStorage not available → Warning dialog still works
- No CSS support for new colors → Falls back to system defaults
- Older browsers without fetch → Uses XMLHttpRequest fallback

## Performance Considerations

1. **Minimal Timers**: Only two active timers (inactivity + warning)
2. **Debounced Activity**: Activity events debounced to 1-second minimum
3. **Efficient Polling**: Session validity checked every 60 seconds (not on every action)
4. **Small Payload**: Audit log requests under 500 bytes
5. **LocalStorage Cleanup**: Session events don't persist indefinitely

## Future Enhancements

1. **Per-Role Configuration**: Administrators configure timeout per role
2. **Device Management**: Users see and manage active sessions
3. **Anomaly Detection**: Alert on login from new IP/device
4. **Sliding Window**: Extend timeout for each user action (not just reset)
5. **Training Progress Auto-Save**: Save work before session expires
6. **Biometric Re-Authentication**: Re-authenticate with fingerprint instead of password

## Troubleshooting

### Warning Dialog Doesn't Appear
- Check browser console for errors
- Verify `session-manager.js` is loaded
- Check if inactivity threshold is correct
- Confirm no JavaScript errors blocking setTimeout

### Logout Not Working
- Check network tab for 204 response from `/api/auth/logout`
- Verify session cookie is being cleared
- Check server logs for 401 errors
- Try clearing browser cache and cookies

### Cross-Tab Sync Not Working
- Verify localStorage is not disabled
- Check if same origin policy is enforced
- Confirm tabs are on same domain
- Look for localStorage quota errors in console

### Audit Log Empty
- Check database connection
- Verify audit_events table exists
- Look for database errors in server logs
- Confirm `/api/audit-log` endpoint returning 204

## Related Documentation

- [Authentication System](./authentication.md)
- [Role-Based Access Control](./rbac.md)
- [Database Schema](./schema.sql)
- [API Endpoints](./api.md)
