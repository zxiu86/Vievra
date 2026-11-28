import { Box, Check, Copy, FileText, Image as ImageIcon } from 'lucide-react';
import { useState } from 'react';
import type { WorldWorkspaceEntry } from '../core/types';
import { classifyWorkspaceFile, formatBytes } from '../world/workspaceLogic';

interface AssetPreviewPaneProps {
  entry: WorldWorkspaceEntry;
}

export function AssetPreviewPane({ entry }: AssetPreviewPaneProps) {
  const [copiedKey, setCopiedKey] = useState<'path' | 'snippet' | null>(null);
  const category = classifyWorkspaceFile(
    entry.path,
    entry.encoding ?? 'text',
    entry.mimeType ?? '',
  );

  const snippet =
    category === 'image'
      ? `const tex = new THREE.TextureLoader().load(files['${entry.path}']);`
      : `// Load via THREE.DefaultLoadingManager or files['${entry.path}']`;

  const copyText = async (text: string, key: 'path' | 'snippet') => {
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1400);
    } catch {
      // ignore
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-4 bg-[#090b10] space-y-4">
      <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] pb-3">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            {category === 'image' ? (
              <ImageIcon className="w-4 h-4 text-violet-400 shrink-0" />
            ) : category === 'model' ? (
              <Box className="w-4 h-4 text-amber-400 shrink-0" />
            ) : (
              <FileText className="w-4 h-4 text-neutral-400 shrink-0" />
            )}
            <span className="text-xs font-mono-tabular font-semibold text-white truncate">
              {entry.path}
            </span>
          </div>
          <div className="text-[11px] font-mono-tabular text-neutral-400">
            {category.toUpperCase()} · {formatBytes(entry.size)}
            {entry.mimeType ? ` · ${entry.mimeType}` : ''}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void copyText(entry.path, 'path')}
          className="min-h-[34px] px-2.5 rounded-sm bg-[#161b26] hover:bg-[#1f2636] border border-white/10 text-[11px] font-medium text-neutral-200 flex items-center gap-1.5 shrink-0"
        >
          {copiedKey === 'path' ? (
            <Check className="w-3.5 h-3.5 text-emerald-400" />
          ) : (
            <Copy className="w-3.5 h-3.5" />
          )}
          <span>{copiedKey === 'path' ? 'Copied' : 'Copy Path'}</span>
        </button>
      </div>

      {category === 'image' && entry.content && (
        <div className="bg-[#0e121a] border border-white/[0.08] rounded-sm p-3 flex items-center justify-center">
          <img
            src={entry.content}
            alt={entry.path}
            className="max-h-56 max-w-full object-contain"
          />
        </div>
      )}

      <div className="bg-[#0e121a] border border-white/[0.08] rounded-sm p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-neutral-300">
            Access inside World scripts
          </span>
          <button
            type="button"
            onClick={() => void copyText(snippet, 'snippet')}
            className="min-h-[28px] px-2 rounded-sm bg-[#161b26] hover:bg-[#1f2636] text-[11px] text-neutral-300 flex items-center gap-1"
          >
            <Copy className="w-3 h-3" />
            <span>{copiedKey === 'snippet' ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
        <pre className="text-[11px] font-mono-tabular text-sky-300 overflow-x-auto whitespace-pre-wrap break-all">
          {snippet}
        </pre>
      </div>
    </div>
  );
}
