/**
 * Audit Logger - Records login, logout, and inactivity events
 */

export class AuditLogger {
  static async logLogin(userId, role, metadata = {}) {
    try {
      await fetch('/api/audit-log', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          eventType: 'login',
          userId,
          userRole: role,
          metadata
        })
      });
    } catch (error) {
      console.error('Failed to log login event:', error);
    }
  }

  static async logLogout(userId, role, metadata = {}) {
    try {
      await fetch('/api/audit-log', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          eventType: 'logout',
          userId,
          userRole: role,
          metadata
        })
      });
    } catch (error) {
      console.error('Failed to log logout event:', error);
    }
  }

  static async logInactivityLogout(userId, role, metadata = {}) {
    try {
      await fetch('/api/audit-log', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          eventType: 'inactivity_logout',
          userId,
          userRole: role,
          metadata
        })
      });
    } catch (error) {
      console.error('Failed to log inactivity logout event:', error);
    }
  }

  static async getAuditLog(filters = {}) {
    try {
      const params = new URLSearchParams(filters);
      const response = await fetch(`/api/audit-log?${params}`, {
        credentials: 'same-origin'
      });
      if (!response.ok) throw new Error('Failed to fetch audit log');
      return await response.json();
    } catch (error) {
      console.error('Failed to fetch audit log:', error);
      return { events: [] };
    }
  }
}
