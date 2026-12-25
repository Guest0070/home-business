import '@fontsource/mukta/400.css';
import '@fontsource/mukta/500.css';
import '@fontsource/mukta/600.css';
import '@fontsource/barlow-condensed/latin-500.css';
import '@fontsource/barlow-condensed/latin-600.css';
import '@fontsource/barlow-condensed/latin-700.css';
import './styles.css';
import { Component, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';

class Guard extends Component {
  state = { error: null };
  static getDerivedStateFromError(error) { return { error }; }
  render() {
    if (!this.state.error) return this.props.children;
    return <div className="empty"><p>This screen stopped working: {this.state.error.message}. Your saved data is safe.</p><button type="button" className="btn btn-primary" onClick={() => { window.location.hash = ''; window.location.reload(); }}>Reload the app</button></div>;
  }
}
createRoot(document.getElementById('root')).render(<StrictMode><Guard><App /></Guard></StrictMode>);
