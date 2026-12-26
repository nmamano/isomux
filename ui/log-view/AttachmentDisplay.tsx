// The files of a message: images, and chips for the rest.
import { useState } from "react";
import type { Attachment } from "../../shared/types.ts";
import {
  DownloadButton,
  ImageCard,
  ImageLightbox,
  type LightboxImage,
} from "./attachment-download.tsx";

function formatFileSize(bytes: number): string {
  if (bytes === 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function FileChip({
  att,
  agentId,
  fileBase,
  isMobile,
}: {
  att: Attachment;
  agentId: string;
  // URL prefix the attachment is served from. Default: this agent's files
  // route; the members chat passes its own.
  fileBase?: string;
  isMobile?: boolean;
}) {
  const isPdf = att.mediaType === "application/pdf";
  const icon = isPdf ? "📄" : "📎";
  const sizeStr = formatFileSize(att.size);
  const href = `${fileBase ?? `/api/files/${agentId}`}/${att.filename}`;
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        maxWidth: "100%",
      }}
    >
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        // The name the iPhone Home Screen file viewer shows and saves under
        // (ui/home-screen-file.ts); the path has only the stored name.
        data-file-name={att.originalName}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          padding: "4px 10px",
          borderRadius: 6,
          background: "var(--bg-hover)",
          border: "1px solid var(--border)",
          color: "var(--text-secondary)",
          fontSize: isMobile ? 13 : 11,
          fontFamily: "var(--font-ui)",
          textDecoration: "none",
          cursor: "pointer",
          maxWidth: "100%",
          // Without it a long name keeps the link at its full width and
          // pushes the download button out of the chip.
          minWidth: 0,
        }}
      >
        <span>{icon}</span>
        <span
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {att.originalName}
        </span>
        {sizeStr && (
          <span style={{ color: "var(--text-ghost)", flexShrink: 0 }}>
            {sizeStr}
          </span>
        )}
      </a>
      <DownloadButton
        src={href}
        name={att.originalName}
        isMobile={isMobile}
        style={{
          boxSizing: "border-box",
          background: "var(--bg-hover)",
          border: "1px solid var(--border)",
          color: "var(--text-secondary)",
        }}
      />
    </span>
  );
}

export function AttachmentDisplay({
  attachments,
  agentId,
  fileBase,
  isMobile,
  hasContent,
}: {
  attachments: Attachment[];
  agentId: string;
  fileBase?: string;
  isMobile?: boolean;
  hasContent?: boolean;
}) {
  const [lightbox, setLightbox] = useState<LightboxImage | null>(null);
  const images = attachments.filter((a) => a.mediaType.startsWith("image/"));
  const files = attachments.filter((a) => !a.mediaType.startsWith("image/"));

  return (
    <>
      {images.length > 0 && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 8,
            marginTop: hasContent ? 8 : 0,
          }}
        >
          {images.map((att) => {
            const src = `${fileBase ?? `/api/files/${agentId}`}/${att.filename}`;
            return (
              <ImageCard
                key={src}
                src={src}
                name={att.originalName}
                isMobile={isMobile}
                onOpen={() => setLightbox({ src, name: att.originalName })}
              />
            );
          })}
        </div>
      )}
      {files.length > 0 && (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 6,
            marginTop: hasContent || images.length > 0 ? 8 : 0,
          }}
        >
          {files.map((att) => (
            <FileChip
              key={att.filename}
              att={att}
              agentId={agentId}
              fileBase={fileBase}
              isMobile={isMobile}
            />
          ))}
        </div>
      )}
      {lightbox && (
        <ImageLightbox
          image={lightbox}
          isMobile={isMobile}
          onClose={() => setLightbox(null)}
        />
      )}
    </>
  );
}
