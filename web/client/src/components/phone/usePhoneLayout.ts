import { useEffect, useState } from "react";
import { phoneLayout, type PhoneLayout } from "../../lib/phone";

function current(): PhoneLayout {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  return phoneLayout(window.matchMedia("(pointer: coarse)").matches, window.innerWidth, window.innerHeight);
}

/** "landscape" or "rotate" on a phone, null everywhere else; follows rotation. */
export function usePhoneLayout(): PhoneLayout {
  const [layout, setLayout] = useState<PhoneLayout>(current);
  useEffect(() => {
    const update = () => setLayout(current());
    const coarse = window.matchMedia("(pointer: coarse)");
    const orientation = window.matchMedia("(orientation: landscape)");
    window.addEventListener("resize", update);
    coarse.addEventListener("change", update);
    orientation.addEventListener("change", update);
    update();
    return () => {
      window.removeEventListener("resize", update);
      coarse.removeEventListener("change", update);
      orientation.removeEventListener("change", update);
    };
  }, []);
  return layout;
}
