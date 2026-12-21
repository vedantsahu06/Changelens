import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';

import '@atlaskit/css-reset';
// Load the shared refinements after the component styles.
import './styles/polish.css';

const container = document.getElementById('root');

const root = createRoot(container);

root.render(<App />);
