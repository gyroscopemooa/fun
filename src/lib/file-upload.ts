export const uploadLabels = (language: string) => {
  if (language.startsWith('ko')) return {
    pick: '파일을 끌어놓거나 눌러서 선택', selected: '선택한 파일',
    remove: (name: string) => `${name} 제거`, limit: (size: string) => `파일당 최대 ${size}`,
    invalid: (reason: string) => reason === 'size' ? '파일 크기가 제한을 초과했어요.' : '지원하는 형식의 파일을 선택해 주세요.'
  };
  if (language.startsWith('ja')) return {
    pick: 'ドラッグ＆ドロップ、またはクリックして選択', selected: '選択したファイル',
    remove: (name: string) => `${name}を削除`, limit: (size: string) => `1ファイル最大 ${size}`,
    invalid: (reason: string) => reason === 'size' ? 'ファイルサイズが上限を超えています。' : '対応形式のファイルを選択してください。'
  };
  if (language.startsWith('zh')) return {
    pick: '拖放文件或点击选择', selected: '已选文件',
    remove: (name: string) => `移除 ${name}`, limit: (size: string) => `每个文件最大 ${size}`,
    invalid: (reason: string) => reason === 'size' ? '文件大小超过限制。' : '请选择支持的文件格式。'
  };
  return {
    pick: 'Drag and drop or click to upload', selected: 'Selected files',
    remove: (name: string) => `Remove ${name}`, limit: (size: string) => `Max ${size} per file`,
    invalid: (reason: string) => reason === 'size' ? 'The file exceeds the size limit.' : 'Choose a supported file type.'
  };
};

export const uploadSize = (bytes: number) => bytes >= 1024 ** 3 ? `${+(bytes / 1024 ** 3).toFixed(1)} GB`
  : bytes >= 1024 ** 2 ? `${+(bytes / 1024 ** 2).toFixed(1)} MB` : `${+(bytes / 1024).toFixed(1)} KB`;

export function invalidUpload(files: File[], accept: string, maxBytes = 0) {
  const tokens = accept.toLowerCase().split(',').map(type => type.trim()).filter(Boolean);
  for (const file of files) {
    const mime = file.type.toLowerCase();
    const name = file.name.toLowerCase();
    if (maxBytes && file.size > maxBytes) return 'size';
    if (tokens.length && !tokens.some(type => type.startsWith('.') ? name.endsWith(type)
      : type.endsWith('/*') ? mime.startsWith(type.slice(0, -1)) : mime === type)) return 'type';
  }
  return null;
}

export function animateUploadRemoval(row: HTMLElement | null, remove: () => void) {
  if (!row || window.matchMedia('(prefers-reduced-motion: reduce)').matches || !row.animate) {
    remove();
    return;
  }
  row.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(-3px)' }], {
    duration: 140, fill: 'forwards'
  }).finished.then(remove, remove);
}
