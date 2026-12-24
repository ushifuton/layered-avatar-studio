import { createRoot } from 'react-dom/client';
import { PreviewApp } from './editor/PreviewApp';
import './editor/preview.css';

const model = new URLSearchParams(location.search).get('model') ?? 'tenshi';
createRoot(document.getElementById('root')!).render(<PreviewApp model={model} />);
