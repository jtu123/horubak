import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { WorkspaceProvider } from './store';
import './styles/tokens.css';
import './styles/app.css';
import './styles/reference-design.css';
import './styles/opus-workspace.css';
import './styles/opus-browse.css';
import './styles/opus-editor.css';
import './styles/opus-utilities.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <WorkspaceProvider><App /></WorkspaceProvider>
    </BrowserRouter>
  </React.StrictMode>,
);
