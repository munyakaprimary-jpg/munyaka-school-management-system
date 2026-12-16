import * as React from "react";
import * as TabsPrimitive from "@radix-ui/react-tabs";

import { cn } from "@/lib/utils";

const TabsContext = React.createContext<{ value?: string } | null>(null);

const SafeTabs = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Root>
>(({ children, ...props }, ref) => (
  <TabsPrimitive.Root ref={ref} {...props}>
    <TabsContext.Provider value={{ value: props.value || props.defaultValue }}>
      {children}
    </TabsContext.Provider>
  </TabsPrimitive.Root>
));
SafeTabs.displayName = "SafeTabs";

const TabsContent = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>
>(({ className, ...props }, ref) => {
  const context = React.useContext(TabsContext);
  const content = (
    <TabsPrimitive.Content
      ref={ref}
      className={cn(
        "mt-2 ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
        className,
      )}
      {...props}
    />
  );

  // If used outside a Tabs component, wrap it in a fallback Tabs root to prevent runtime crashes
  if (!context) {
    return (
      <TabsPrimitive.Root defaultValue={props.value}>
        {content}
      </TabsPrimitive.Root>
    );
  }

  return content;
});
TabsContent.displayName = TabsPrimitive.Content.displayName;

export { SafeTabs as Tabs, TabsList, TabsTrigger, TabsContent };
