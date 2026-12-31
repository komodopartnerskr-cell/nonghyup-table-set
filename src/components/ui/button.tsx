import type { ComponentPropsWithoutRef } from "react";
import { Button as BaseButton } from "@base-ui/react/button";

type ButtonProps = ComponentPropsWithoutRef<typeof BaseButton> & {
  variant?: "default" | "primary" | "secondary" | "outline" | "ghost" | "destructive";
  size?: "sm" | "md" | "lg" | "icon";
};

export function Button({
  variant = "default",
  size = "md",
  className = "",
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <BaseButton
      type={type}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={`coss-button ${className}`.trim()}
      {...props}
    />
  );
}
