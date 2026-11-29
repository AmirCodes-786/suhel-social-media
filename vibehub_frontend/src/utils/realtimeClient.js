import api, { ErrorType, classifyError, onAuthRecovered } from '../api';

class RealtimeClient {
  constructor() {
    this.eventSource = null;
    this.userId = null;
    this.connected = false;
    this.reconnectTimer = null;
    this.retryCount = 0;
    this.connectionPromise = null;
    this.connectionGeneration = 0;
    this.listeners = new Map(); // event -> Set<cb>
    this.statusListeners = new Set();
    this.unsubscribeAuthRecovery = onAuthRecovered(() => {
      if (this.userId && !this.eventSource && !this.connectionPromise) {
        this.connect(this.userId);
      }
    });
  }

  on(event, callback) {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event).add(callback);
    return () => {
      this.listeners.get(event)?.delete(callback);
    };
  }

  onStatusChange(callback) {
    this.statusListeners.add(callback);
    callback(this.connected);
    return () => {
      this.statusListeners.delete(callback);
    };
  }

  setConnected(next) {
    if (this.connected !== next) {
      this.connected = next;
      for (const cb of this.statusListeners) {
        try {
          cb(next);
        } catch {
          // Ignore listener errors
        }
      }
    }
  }

  dispatch(event, data) {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const cb of set) {
      try {
        cb(data);
      } catch (err) {
        console.error(`[Realtime] Error in ${event} listener:`, err);
      }
    }
  }

  async connect(userId) {
    if (!userId) return;
    if (this.userId === userId && this.eventSource && this.eventSource.readyState !== EventSource.CLOSED) {
      return;
    }
    if (this.userId === userId && this.connectionPromise) return this.connectionPromise;

    this.disconnect();
    this.userId = userId;
    const generation = this.connectionGeneration;

    this.connectionPromise = (async () => {
      try {
        const { data } = await api.post('/api/realtime/ticket');
        if (!data?.ticket || this.userId !== userId || generation !== this.connectionGeneration) return;

        const baseUrl = api.defaults.baseURL || 'http://localhost:5000';
        const streamUrl = `${baseUrl}/api/realtime/stream?ticket=${encodeURIComponent(data.ticket)}`;
        const es = new EventSource(streamUrl);
        this.eventSource = es;

        es.addEventListener('connected', () => {
          if (generation !== this.connectionGeneration || this.eventSource !== es) return;
          this.retryCount = 0;
          this.setConnected(true);
        });

        const events = ['message:new', 'message:deleted', 'conversation:cleared', 'notification:new'];
        for (const evt of events) {
          es.addEventListener(evt, (e) => {
            try {
              const parsed = JSON.parse(e.data);
              this.dispatch(evt, parsed);
            } catch {
              // Ignore malformed SSE payload
            }
          });
        }

        es.onerror = () => {
          if (generation !== this.connectionGeneration || this.eventSource !== es) return;
          this.setConnected(false);
          es.close();
          this.eventSource = null;
          console.warn('[Realtime] SSE connection closed; reconnecting with backoff')
          this.scheduleReconnect();
        };
      } catch (error) {
        if (generation !== this.connectionGeneration) return;
        this.setConnected(false);
        const errorType = classifyError(error);
        console.warn(
          `[Realtime] Ticket request failed (${errorType}${error.response?.status ? `, HTTP ${error.response.status}` : ''})`
        )
        if (errorType !== ErrorType.AUTH_ERROR && errorType !== ErrorType.FORBIDDEN) {
          this.scheduleReconnect();
        }
      }
    })();

    try {
      await this.connectionPromise;
    } finally {
      if (generation === this.connectionGeneration) {
        this.connectionPromise = null;
      }
    }
  }

  scheduleReconnect() {
    if (!this.userId || this.reconnectTimer) return;
    const delay = Math.min(30000, 1500 * Math.pow(2, this.retryCount)) + Math.random() * 500;
    this.retryCount = Math.min(this.retryCount + 1, 5);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.userId) {
        this.connect(this.userId);
      }
    }, delay);
  }

  disconnect() {
    this.connectionGeneration += 1;
    this.userId = null;
    this.retryCount = 0;
    this.connectionPromise = null;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    this.setConnected(false);
  }
}

export const realtimeClient = new RealtimeClient();
export default realtimeClient;
