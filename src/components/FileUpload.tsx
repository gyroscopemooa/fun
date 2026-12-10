import { useRef, useState, type Ref } from 'react';
import { animateUploadRemoval, invalidUpload, uploadLabels, uploadSize } from '../lib/file-upload';
import '../styles/file-upload.css';

type Props = {
  accept: string;
  label?: string;
  hint?: string;
  locale?: string;
  multiple?: boolean;
  disabled?: boolean;
  maxBytes?: number;
  showFiles?: boolean;
  delegateDrop?: boolean;
  onFiles: (files: File[]) => void;
  inputRef?: Ref<HTMLInputElement>;
};

export default function FileUpload({
  accept, label, hint, locale = 'ko', multiple, disabled, maxBytes, showFiles = true, delegateDrop = false, onFiles, inputRef
}: Props) {
  const input = useRef<HTMLInputElement | null>(null);
  const currentFiles = useRef<File[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const copy = uploadLabels(locale);
  const details = [hint || accept, maxBytes ? copy.limit(uploadSize(maxBytes)) : ''].filter(Boolean).join(' · ');

  const select = (incoming: File[]) => {
    if (disabled || !incoming.length) return;
    const next = multiple ? incoming : incoming.slice(0, 1);
    const rejected = invalidUpload(next, accept, maxBytes);
    setError(rejected ? copy.invalid(rejected) : '');
    if (rejected) return;
    currentFiles.current = next;
    setFiles(next);
    onFiles(next);
  };

  return <div className="file-upload">
    <input type="file" hidden accept={accept} multiple={multiple} disabled={disabled}
      ref={node => { input.current = node; if (typeof inputRef === 'function') inputRef(node); else if (inputRef) inputRef.current = node; }}
      onChange={event => { select(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = ''; }} />
    <button type="button" className="file-drop-zone" disabled={disabled} data-dragging={dragging ? '' : undefined}
      onClick={() => input.current?.click()}
      onDragOver={event => { event.preventDefault(); if (!disabled) setDragging(true); }}
      onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false); }}
      onDrop={event => {
        setDragging(false);
        if (delegateDrop) return;
        event.preventDefault();
        event.stopPropagation();
        select(Array.from(event.dataTransfer.files));
      }}>
      <span className="file-upload-icon" aria-hidden="true" />
      <strong>{label || copy.pick}</strong>
      <small>{details}</small>
    </button>
    {showFiles && <ul className="file-upload-list" aria-label={copy.selected}>
      {files.map((file, index) => <li key={`${file.name}-${index}`}>
        <span>{file.name}</span><small>{uploadSize(file.size)}</small>
        <button type="button" disabled={disabled} aria-label={copy.remove(file.name)} onClick={event => {
          event.currentTarget.disabled = true;
          animateUploadRemoval(event.currentTarget.closest('li'), () => {
            if (!currentFiles.current.includes(file)) return;
            const next = currentFiles.current.filter(item => item !== file);
            currentFiles.current = next;
            setFiles(next);
            onFiles(next);
          });
        }}>×</button>
      </li>)}
    </ul>}
    <p className="file-upload-error" role="alert">{error}</p>
  </div>;
}
