import { mount } from 'svelte';
import './tokens.css';
import './app.css';
import App from './App.svelte';

mount(App, { target: document.getElementById('app') });
import('./lib/push.js').then((m) => m.register());
