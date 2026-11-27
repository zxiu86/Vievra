import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Download,
  Play,
  RotateCw,
  Save,
} from 'lucide-react';
import { useRef, useState } from 'react';
import {
  NOVERA_EXTENSION_API_VERSION,
  type ExtensionManifest,
} from '../extensions/ExtensionAPI';
import { NEW_EXTENSION_TEMPLATE_CODE } from '../extensions/starterExtensions';

export interface CodeEditorTarget {
  mode: 'create' | 'edit';
  manifest: ExtensionManifest;
  code: string;
  isActive: boolean;
  errorMessage?: string;
}

interface ExtensionCodeEditorProps {
  target: CodeEditorTarget;
  onCancel: () => void;
  onSaveOnly: (manifest: ExtensionManifest, code: string, isNew: boolean) => Promise<{ ok: boolean; error?: string }>;
  onSaveAndRun: (manifest: ExtensionManifest, code: string, isNew: boolean) => Promise<{ ok: boolean; error?: string }>;
}

const SNIPPETS: Array<{ label: string; snippet: string }> = [
  {
    label: '+ Box',
    snippet: `
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(3, 3, 3),
    new THREE.MeshStandardMaterial({ color: '#60a5fa', roughness: 0.5 }),
  );
  box.position.y = 1.5;
  world.add(box, { name: 'Custom Block', position: [0, world.sampleSurface(0, 0) ?? 0, 0] });
`,
  },
  {
    label: '+ Terrain',
    snippet: `
  const ground = new THREE.Mesh(
    new THREE.BoxGeometry(32, 0.4, 32),
    new THREE.MeshStandardMaterial({ color: '#4d7c4f', roughness: 0.9 }),
  );
  ground.position.y = -0.2;
  world.add(ground, { id: 'ground-patch', name: 'Ground Patch', surface: true });
`,
  },
  {
    label: '+ Light',
    snippet: `
  const lamp = new THREE.Group();
  const light = new THREE.PointLight('#fbbf24', 5, 20, 2);
  light.position.y = 4;
  lamp.add(light);
  world.add(lamp, { name: 'Beacon Light', position: [4, 0, 4] });
`,
  },
  {
    label: '+ Action',
    snippet: `
  novera.registerTool({
    id: 'custom-action',
    label: 'Run Custom Action',
    description: 'Adds a procedural object to the world.',
    action() {
      const mesh = new THREE.Mesh(
        new THREE.ConeGeometry(1.5, 4, 8),
        new THREE.MeshStandardMaterial({ color: '#f59e0b' }),
      );
      mesh.position.y = 2;
      world.add(mesh, { name: 'Action Cone', position: [0, world.sampleSurface(0, 0) ?? 0, 0] });
    },
  });
`,
  },
];

export function createNewEditorTarget(): CodeEditorTarget {
  const suffix = Math.random().toString(36).slice(2, 6);
  return {
    mode: 'create',
    manifest: {
      id: `custom.ext-${suffix}`,
      name: 'My Custom Extension',
      version: '1.0.0',
      apiVersion: NOVERA_EXTENSION_API_VERSION,
      author: 'Creator',
      description: 'Custom programmable 3D extension.',
      capabilities: ['assets', 'tools'],
    },
    code: NEW_EXTENSION_TEMPLATE_CODE,
    isActive: false,
  };
}

export function ExtensionCodeEditor(props: ExtensionCodeEditorProps) {
  const { target, onCancel, onSaveOnly, onSaveAndRun } = props;

  const [id, setId] = useState(target.manifest.id);
  const [name, setName] = useState(target.manifest.name);
  const [version, setVersion] = useState(target.manifest.version);
  const [description, setDescription] = useState(target.manifest.description);
  const [code, setCode] = useState(target.code);
  const [error, setError] = useState<string | null>(target.errorMessage ?? null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [docsOpen, setDocsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const buildManifest = (): ExtensionManifest => ({
    ...target.manifest,
    id: id.trim() || target.manifest.id,
    name: name.trim() || 'Untitled Extension',
    version: version.trim() || '1.0.0',
    description: description.trim(),
    apiVersion: NOVERA_EXTENSION_API_VERSION,
  });

  const insertSnippet = (snippet: string) => {
    const el = textareaRef.current;
    if (!el) {
      setCode((prev) => `${prev}\n${snippet}`);
      return;
    }
    const start = el.selectionStart ?? code.length;
    const end = el.selectionEnd ?? code.length;
    const next = code.slice(0, start) + snippet + code.slice(end);
    setCode(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + snippet.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const handleSave = async (runAfter: boolean) => {
    setBusy(true);
    setError(null);
    setStatusNote(null);
    const manifest = buildManifest();
    const res = runAfter
      ? await onSaveAndRun(manifest, code, target.mode === 'create')
      : await onSaveOnly(manifest, code, target.mode === 'create');
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? 'Extension failed.');
    } else {
      setStatusNote(runAfter ? 'Saved & running in world.' : 'Extension saved.');
    }
  };

  const handleDownloadJson = () => {
    const pkg = {
      manifest: buildManifest(),
      code,
    };
    const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(id.trim() || 'extension').replace(/[^a-z0-9._-]+/gi, '_')}.novera-ext.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#101319]">
      {/* Editor Top Bar */}
      <div className="px-3 py-2 border-b border-white/[0.08] flex items-center justify-between gap-2 shrink-0">
        <button
          type="button"
          onClick={onCancel}
          className="min-h-[44px] md:min-h-[34px] px-2.5 rounded-md text-xs font-medium text-neutral-300 hover:text-white hover:bg-white/[0.06] flex items-center gap-1.5"
        >
          <ArrowLeft className="w-4 h-4 md:w-3.5 md:h-3.5" />
          <span>Back</span>
        </button>

        <span className="text-xs font-semibold text-neutral-100 truncate">
          {target.mode === 'create' ? 'New Extension' : `Edit: ${name || id}`}
        </span>

        <button
          type="button"
          onClick={handleDownloadJson}
          title="Export extension package (.novera-ext.json)"
          aria-label="Export extension file"
          className="min-h-[44px] min-w-[44px] md:min-h-[34px] md:min-w-[34px] rounded-md text-neutral-300 hover:text-white hover:bg-white/[0.06] flex items-center justify-center"
        >
          <Download className="w-4 h-4 md:w-3.5 md:h-3.5" />
        </button>
      </div>

      {/* Scrollable Metadata + Code Area */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3 flex flex-col min-h-0">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 shrink-0">
          <div>
            <label htmlFor="ext-name-input" className="block text-[11px] text-neutral-400 mb-1">
              Name
            </label>
            <input
              id="ext-name-input"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full min-h-[44px] md:min-h-[34px] bg-[#0b0d12] border border-white/10 rounded-md px-2.5 text-base md:text-xs text-white focus:outline-none focus:border-blue-500"
            />
          </div>
          <div>
            <label htmlFor="ext-id-input" className="block text-[11px] text-neutral-400 mb-1">
              Extension ID
            </label>
            <input
              id="ext-id-input"
              type="text"
              value={id}
              disabled={target.mode === 'edit'}
              onChange={(e) => setId(e.target.value)}
              className="w-full min-h-[44px] md:min-h-[34px] bg-[#0b0d12] border border-white/10 rounded-md px-2.5 text-base md:text-xs font-mono-tabular text-neutral-200 disabled:opacity-50 focus:outline-none focus:border-blue-500"
            />
          </div>
          <div>
            <label htmlFor="ext-ver-input" className="block text-[11px] text-neutral-400 mb-1">
              Version
            </label>
            <input
              id="ext-ver-input"
              type="text"
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              className="w-full min-h-[44px] md:min-h-[34px] bg-[#0b0d12] border border-white/10 rounded-md px-2.5 text-base md:text-xs font-mono-tabular text-neutral-200 focus:outline-none focus:border-blue-500"
            />
          </div>
          <div>
            <label htmlFor="ext-desc-input" className="block text-[11px] text-neutral-400 mb-1">
              Description
            </label>
            <input
              id="ext-desc-input"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full min-h-[44px] md:min-h-[34px] bg-[#0b0d12] border border-white/10 rounded-md px-2.5 text-base md:text-xs text-neutral-200 focus:outline-none focus:border-blue-500"
            />
          </div>
        </div>

        {/* Collapsible Concise Extension API Reference */}
        <div className="bg-[#151922] border border-white/[0.07] rounded-md shrink-0">
          <button
            type="button"
            onClick={() => setDocsOpen((v) => !v)}
            className="w-full min-h-[44px] md:min-h-[34px] px-3 flex items-center justify-between text-xs font-medium text-neutral-200 hover:text-white"
          >
            <span className="flex items-center gap-1.5">
              <BookOpen className="w-3.5 h-3.5 text-blue-400" />
              <span>NOVERA Extension API v{NOVERA_EXTENSION_API_VERSION}</span>
            </span>
            {docsOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
          {docsOpen && (
            <div className="px-3 pb-3 pt-1 border-t border-white/[0.06] text-[11px] text-neutral-300 space-y-1.5 font-mono-tabular leading-relaxed">
              <div>
                <span className="text-blue-400">export function activate(novera)</span> — entry point
              </div>
              <div>
                <span className="text-emerald-400">novera.THREE</span> — Three.js library
              </div>
              <div>
                <span className="text-emerald-400">novera.world.add(obj, {'{ id, name, position, surface }'})</span> — add 3D mesh/light
              </div>
              <div>
                <span className="text-emerald-400">novera.world.sampleSurface(x, z)</span> — terrain height or null
              </div>
              <div>
                <span className="text-emerald-400">novera.environment.set(patch)</span> / <span className="text-emerald-400">reset()</span> — sky, sun, fog
              </div>
              <div>
                <span className="text-emerald-400">novera.registerAsset(def)</span> / <span className="text-emerald-400">registerTool(def)</span>
              </div>
            </div>
          )}
        </div>

        {/* Quick Mobile Snippets */}
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <span className="text-[11px] text-neutral-500 mr-1">Insert:</span>
          {SNIPPETS.map((s) => (
            <button
              key={s.label}
              type="button"
              onClick={() => insertSnippet(s.snippet)}
              className="min-h-[36px] md:min-h-[28px] px-2.5 rounded bg-[#181d27] hover:bg-[#222938] border border-white/10 text-xs font-mono-tabular text-neutral-200"
            >
              {s.label}
            </button>
          ))}
        </div>

        {error && (
          <div
            role="alert"
            data-testid="extension-editor-error"
            className="bg-red-950/60 border border-red-500/40 rounded-md p-2.5 text-xs text-red-200 flex items-start gap-2 shrink-0"
          >
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <span className="font-mono-tabular break-words">{error}</span>
          </div>
        )}

        {statusNote && !error && (
          <div className="bg-emerald-950/50 border border-emerald-500/35 rounded-md px-3 py-2 text-xs text-emerald-200 shrink-0">
            {statusNote}
          </div>
        )}

        {/* Code Textarea */}
        <div className="flex-1 flex flex-col min-h-[220px]">
          <label htmlFor="ext-code-textarea" className="sr-only">
            Extension JavaScript Code
          </label>
          <textarea
            ref={textareaRef}
            id="ext-code-textarea"
            data-testid="extension-code-textarea"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            className="flex-1 w-full min-h-[220px] bg-[#0a0c10] border border-white/12 rounded-md p-3 font-mono-tabular text-base md:text-xs leading-relaxed text-neutral-100 focus:outline-none focus:border-blue-500 resize-none"
          />
        </div>
      </div>

      {/* Footer Actions */}
      <div className="p-3 border-t border-white/[0.08] bg-[#12151b] flex items-center gap-2 shrink-0">
        <button
          type="button"
          disabled={busy}
          onClick={() => handleSave(false)}
          className="flex-1 min-h-[44px] md:min-h-[36px] px-3 rounded-md bg-[#1c2230] hover:bg-[#252d3f] text-xs font-medium text-neutral-100 border border-white/10 flex items-center justify-center gap-1.5 disabled:opacity-50"
        >
          <Save className="w-4 h-4 md:w-3.5 md:h-3.5" />
          <span>Save</span>
        </button>
        <button
          type="button"
          disabled={busy}
          data-testid="extension-save-run-btn"
          onClick={() => handleSave(true)}
          className="flex-[1.5] min-h-[44px] md:min-h-[36px] px-3 rounded-md bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white flex items-center justify-center gap-1.5 disabled:opacity-50"
        >
          {target.isActive ? (
            <RotateCw className="w-4 h-4 md:w-3.5 md:h-3.5" />
          ) : (
            <Play className="w-4 h-4 md:w-3.5 md:h-3.5" />
          )}
          <span>{target.isActive ? 'Save & Reload' : 'Save & Run'}</span>
        </button>
      </div>
    </div>
  );
}
