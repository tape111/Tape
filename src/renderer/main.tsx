import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { Localized, LocaleProvider } from './utils/locale';
import './styles.css';
import './desktop-ui.css';
import './workspace-tools.css';

interface BoundaryState {
  error: Error | null;
}

class RootErrorBoundary extends React.Component<{ children: React.ReactNode }, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            height: '100vh',
            display: 'grid',
            placeItems: 'center',
            background: '#0d0e11',
            color: '#eceef2',
            padding: 24,
            fontFamily: 'Segoe UI, sans-serif',
          }}
        >
          <div
            style={{
              maxWidth: 520,
              background: '#16181e',
              border: '1px solid rgba(255,255,255,0.12)',
              borderRadius: 12,
              padding: 20,
            }}
          >
            <h2 style={{ margin: '0 0 8px', fontSize: 16 }}>
              <Localized>{t => t('Tape 界面遇到渲染异常', 'Tape could not render the interface')}</Localized>
            </h2>
            <p style={{ margin: '0 0 12px', fontSize: 13, color: '#9ba1ae', fontFamily: 'Consolas, monospace' }}>
              {this.state.error.message}
            </p>
            <button
              onClick={() => window.location.reload()}
              style={{
                padding: '6px 14px',
                borderRadius: 8,
                background: '#eceef2',
                color: '#0d0e11',
                fontWeight: 600,
                cursor: 'pointer',
                border: 'none',
              }}
            >
              <Localized>{t => t('重新加载界面', 'Reload interface')}</Localized>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <LocaleProvider>
        <RootErrorBoundary>
          <App />
        </RootErrorBoundary>
      </LocaleProvider>
    </React.StrictMode>,
  );
}
