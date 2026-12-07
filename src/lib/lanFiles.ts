export function downloadFile(name: string, file: Blob) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(file);
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function pickSqlFile(): Promise<File | null> {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".sql,application/sql";
  return new Promise((resolve) => {
    input.addEventListener("change", () =>
      resolve(input.files?.item(0) ?? null),
    );
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}
