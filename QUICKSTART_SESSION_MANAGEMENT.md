# Session Management - Quick Start Guide

## Overview

The Delgado LMS now includes comprehensive session management with:
- Manual sign-out button (upper-right corner)
- Automatic 30-minute inactivity timeout
- 5-minute countdown warning (at 25 minutes)
- Complete audit trail logging
- Cross-tab session synchronization

## Key Features at a Glance

### Sign-Out Button
- **Location**: Upper-right header, next to user avatar
- **Icon**: 🚪 Logout icon
- **Action**: Click to immediately end session and return to login

### Automatic Timeout
- **Idle Time**: 30 minutes = automatic logout
- **Warning At**: 25 minutes idle
- **Countdown**: 5 minutes to stay logged in or complete logout
- **Activities Reset Timer**: Mouse, keyboard, scroll, touch, video playback

### Warning Dialog
When you've been idle for 25 minutes:
1. Dialog appears with "Session Expiring Soon" message
2. Countdown shows 5:00 and counts down to 0:00
3. Click "Stay Signed In" to continue (resets timer to 30 minutes)
4. Click "Sign Out" to logout immediately
5. No action = automatic logout after countdown

### Audit Trail
Every login, logout, and timeout is recorded:
- **Admin View**: Settings > Audit Log
- **Information Logged**: User ID, role, timestamp, IP address, browser info
- **Security**: No passwords logged; server timestamps used

### Multiple Tabs
If you have the LMS open in multiple browser tabs:
- Activity in one tab resets the timer in other tabs
- Warning shown in one tab appears in all tabs
- Logout in one tab logs you out everywhere

## Configuration

**Current Settings** (can be changed in `assets/session-manager.js`):
```javascript
INACTIVITY_TIMEOUT: 30 * 60 * 1000     // 30 minutes
WARNING_THRESHOLD: 25 * 60 * 1000      // 25 minutes
WARNING_DURATION: 5 * 60 * 1000        // 5-minute countdown
```

## For Administrators

### View Audit Logs
1. Go to Settings > Audit Log
2. Filter by:
   - Date range
   - Action (login, logout, inactivity timeout)
   - User
3. Export as CSV for compliance reporting

### Future Configuration
Administrators will be able to set different timeout values per role:
- Different timeouts for Admin, Driver, and Office Employee roles
- Configure warning thresholds
- Adjust countdown duration

## Troubleshooting

### Session Expired Message
If you see "Your session expired due to inactivity" on login:
- Your session was inactive for 30 minutes
- Simply log in again with your credentials
- No data has been lost (auto-save features protect training progress)

### Warning Dialog Not Appearing
- Check if browser settings allow popups
- Try refreshing the page
- Clear browser cache and reload

### Still Logged In After Timeout?
- Clear browser cookies
- Check if you have multiple tabs open (one might still be active)
- Try logging out and back in

### Audit Log Empty
- Ask your database administrator to verify connection
- Check if your role has permission to view audit logs

## Security

✅ **What's Protected**:
- Session tokens stored securely (can't be accessed by JavaScript)
- CSRF protection enabled
- IP addresses tracked for security
- Server validates every request
- Passwords never logged

✅ **What's Safe**:
- Training progress auto-saved before logout
- Database records preserved after session ends
- No data loss on timeout

## Keyboard Shortcuts

| Key | Action |
|-----|--------|
| Tab | Navigate through warning dialog buttons |
| Enter/Space | Activate focused button |
| Escape | Dismiss warning dialog (doesn't extend session) |

## Browser Support

✅ Works on:
- Desktop: Chrome, Firefox, Safari, Edge
- Tablet: iPad, Android tablets
- Mobile: iPhone, Android phones

## Need Help?

1. **Activity Not Resetting Timer?**
   - Try moving mouse or typing
   - Scroll the page
   - Tap on mobile devices

2. **Can't Click "Stay Signed In"?**
   - Try using keyboard (Tab to button, Enter to click)
   - Close any popups that might be blocking the dialog

3. **Automatic Logout Too Aggressive?**
   - Contact administrator to request different timeout
   - Current default: 30 minutes (25 before warning)

4. **Audit Log Issues?**
   - Check if you have admin permissions
   - Verify database connection
   - Contact administrator

## Technical Details

**Files Involved**:
- `assets/session-manager.js` - Handles timeouts and warnings
- `assets/audit-logger.js` - Records events
- `index.html` - Sign-out button UI
- `server/app.js` - Backend endpoints
- `server/schema.sql` - Database audit_events table

**API Endpoints**:
- `POST /api/auth/logout` - Sign out
- `POST /api/audit-log` - Log event (auto-called)
- `GET /api/session` - Check session validity

## Related Docs

- Full documentation: `docs/SESSION_MANAGEMENT.md`
- Implementation details: `SESSION_MANAGEMENT_SUMMARY.md`
- Tests: `tests/session-management.test.js`

---

**Version**: 1.0
**Last Updated**: December 19, 2024
**Status**: Production Ready ✅
