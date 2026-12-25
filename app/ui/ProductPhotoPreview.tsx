"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import styles from "./ProductPhotoPreview.module.css";

export type PhotoPreview = { anchor: HTMLElement; src: string };

const edge = 8;
const gap = 12;

export default function ProductPhotoPreview({ photo, onClose }: {
  photo: PhotoPreview;
  onClose: () => void;
}) {
  const imageRef = useRef<HTMLImageElement>(null);
  const place = useCallback((image: HTMLImageElement) => {
    if (!image.naturalWidth || !photo.anchor.isConnected) return;
    const anchor = photo.anchor.getBoundingClientRect();
    const { width, height } = image.getBoundingClientRect();
    const viewport = document.documentElement;
    const right = anchor.right + gap;
    const left = right + width <= viewport.clientWidth - edge ? right : Math.max(edge, anchor.left - width - gap);
    const top = Math.max(edge, Math.min(anchor.top - edge, viewport.clientHeight - height - edge));
    image.style.left = `${left}px`;
    image.style.top = `${top}px`;
    image.style.visibility = "visible";
  }, [photo]);

  useLayoutEffect(() => {
    if (imageRef.current?.complete) place(imageRef.current);
  }, [place]);

  useEffect(() => {
    window.addEventListener("scroll", onClose, { capture: true, passive: true });
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("scroll", onClose, true);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  return createPortal(
    <img key={photo.src} ref={imageRef} className={styles.photo} src={photo.src} alt="" aria-hidden="true"
      referrerPolicy="no-referrer" onLoad={event => place(event.currentTarget)} onError={onClose}/>,
    document.body,
  );
}
