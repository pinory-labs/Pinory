import { BrandMark, useBrandName } from "./BrandMark";

export function AuthBrand() {
  const { primary, secondary } = useBrandName();
  return <div className="auth-brand">
    <BrandMark size={36} />
    <strong>{primary}</strong>
    {secondary && <span lang="zh-CN">{secondary}</span>}
  </div>;
}
