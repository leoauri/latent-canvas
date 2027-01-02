// Entry module: default export is the root component the bootstrap renders.
import Workspace from './app/Workspace.jsx';
import Chat, { SummonPill } from './chat/Chat.jsx';
import { Windows } from './ui/FloatingWindow.jsx';
import './net/index.js'; // multiplayer: sessions, sync, blobs
import './lib/models.js'; // sound: nothing here uses it, but modules and agents find it running
import './lib/audioIO.js';
import './chat/audioHealth.js'; // the agent's audio_health tool
import { SessionPill } from './net/SessionWindow.jsx';
import { AssetsPill } from './net/AssetsWindow.jsx';
import { ChangesPill } from './net/ChangesWindow.jsx';
import { ModulesPill } from './net/ModulesWindow.jsx';
import { EnginePill } from './app/EnginePill.jsx';
import { PreviewFrame } from './app/PreviewFrame.jsx';
import { Guide } from './ui/guide/Guide.jsx';
import { PillRow } from './ui/pills.jsx';
import { ViewPill } from './net/ViewPill.jsx';
import { env } from '@live/runtime';
import './main.css';

export default function App() {
  // An exported session on a web server: what is on the canvas, without what is for working on it.
  if (env.view)
    return (
      <div class="layout">
        <main class="layout-app">
          <Workspace />
        </main>
        <Windows />
        <PillRow>
          <EnginePill />
          <ViewPill />
        </PillRow>
      </div>
    );
  return (
    <div class="layout">
      <main class="layout-app">
        <Workspace />
      </main>
      <Windows />
      <PillRow>
        <EnginePill />
        <ModulesPill />
        <AssetsPill />
        <ChangesPill />
        <SessionPill />
        <SummonPill />
      </PillRow>
      <Chat />
      <PreviewFrame />
      <Guide />
    </div>
  );
}
