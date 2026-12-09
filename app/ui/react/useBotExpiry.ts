import { useEffect, useState } from "react";

export function useBotExpiry(expiresAt?: number) {
  const [expired, setExpired] = useState(() => expiresAt !== undefined && expiresAt <= Date.now());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      const remaining = expiresAt === undefined ? Infinity : expiresAt - Date.now();
      setExpired(remaining <= 0);
      if (Number.isFinite(remaining) && remaining > 0) timer = setTimeout(update, Math.min(remaining, 2_000_000_000));
    };
    update();
    return () => clearTimeout(timer);
  }, [expiresAt]);
  return expired;
}
