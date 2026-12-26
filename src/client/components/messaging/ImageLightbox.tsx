import { Dialog } from "../ui/Dialog";

interface ImageLightboxProps {
  imageUrl: string | null;
  alt: string;
  onClose: () => void;
}

export function ImageLightbox({ imageUrl, alt, onClose }: ImageLightboxProps) {
  return (
    <Dialog
      open={Boolean(imageUrl)}
      onClose={onClose}
      variant="lightbox"
      ariaLabel={alt}
      panelClassName="relative flex max-h-[90vh] max-w-[92vw] items-center justify-center rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2"
    >
      {imageUrl && (
        <img
          src={imageUrl}
          alt={alt}
          className="max-h-[85vh] max-w-[90vw] rounded-xl object-contain shadow-2xl"
        />
      )}
    </Dialog>
  );
}
