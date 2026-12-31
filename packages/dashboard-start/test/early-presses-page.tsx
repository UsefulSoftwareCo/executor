import { Suspense, use, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@executor-js/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@executor-js/ui/components/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@executor-js/ui/components/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@executor-js/ui/components/tabs";
import { OpenerOwner } from "@executor-js/ui/hooks/opener";
import { holdEarlyPresses } from "../src/implementation/early-presses.ts";

const acted = (what: string) => {
  Reflect.set(window, "acted", [...(Reflect.get(window, "acted") ?? []), what]);
};
const opening = (what: string) => (open: boolean) => acted(`${open ? "open" : "close"} ${what}`);

type Person = { readonly id: string; readonly name: string };

const markLive = (node: HTMLElement | null) => {
  if (node !== null) node.dataset["live"] = "yes";
};

function Controls({ person, copy }: { readonly person: Person; readonly copy: string }) {
  const [tab, setTab] = useState("one");
  const [owner, setOwner] = useState(person.id);
  useLayoutEffect(() => {
    const change = () => flushSync(() => setOwner("another person"));
    addEventListener("person-changes", change);
    return () => removeEventListener("person-changes", change);
  }, []);
  return (
    <OpenerOwner value={owner}>
      <main data-copy={copy} data-owner={owner} ref={markLive}>
        <DropdownMenu onOpenChange={opening("account")}>
          <DropdownMenuTrigger aria-label={`Account: ${person.name}`} pressIdentity="account">
            {person.name}
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Profile</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => acted("sign out")}>Sign out</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu onOpenChange={opening("row")}>
          <DropdownMenuTrigger>More</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Row action</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Popover onOpenChange={opening("filters")}>
          <PopoverTrigger pressIdentity="filters">Filters</PopoverTrigger>
          <PopoverContent>Filter panel</PopoverContent>
        </Popover>
        <Dialog onOpenChange={opening("rename")}>
          <DialogTrigger pressIdentity="rename">Rename</DialogTrigger>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>Rename app</DialogTitle>
          </DialogContent>
        </Dialog>
        <Tabs
          value={tab}
          onValueChange={(next) => {
            acted(`open ${next}`);
            setTab(next);
          }}
        >
          <TabsList>
            <TabsTrigger value="one" pressIdentity="tab one">
              One
            </TabsTrigger>
            <TabsTrigger value="two" pressIdentity="tab two">
              Two
            </TabsTrigger>
          </TabsList>
          <TabsContent value="one">First panel</TabsContent>
          <TabsContent value="two">Second panel</TabsContent>
        </Tabs>
        <Tabs
          defaultValue="three"
          activationMode="manual"
          onValueChange={(next) => acted(`open ${next}`)}
        >
          <TabsList>
            <TabsTrigger value="three" pressIdentity="tab three">
              Three
            </TabsTrigger>
            <TabsTrigger value="four" pressIdentity="tab four">
              Four
            </TabsTrigger>
          </TabsList>
          <TabsContent value="three">Third panel</TabsContent>
          <TabsContent value="four">Fourth panel</TabsContent>
        </Tabs>
        <button type="button" onClick={() => acted("delete")}>
          Delete
        </button>
        <input aria-label="Search" />
      </main>
    </OpenerOwner>
  );
}

function Sibling({ data }: { readonly data: Promise<string> }) {
  return <p>{use(data)}</p>;
}

function Arriving({
  data,
  sibling,
}: {
  readonly data: Promise<Person>;
  readonly sibling: Promise<string>;
}) {
  return (
    <>
      <Controls person={use(data)} copy="second" />
      <Sibling data={sibling} />
    </>
  );
}

const markReady = (node: HTMLOutputElement | null) => {
  if (node !== null) node.textContent = "ready";
};

export function EarlyPressesPage({
  hold,
  first,
  data,
  sibling,
}: {
  readonly hold: boolean;
  readonly first: Person;
  readonly data: Promise<Person>;
  readonly sibling: Promise<string>;
}) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <title>Early presses</title>
        {hold && <script dangerouslySetInnerHTML={{ __html: holdEarlyPresses }} />}
      </head>
      <body style={{ minHeight: "3000px" }}>
        <Suspense fallback={<Controls person={first} copy="first" />}>
          <Arriving data={data} sibling={sibling} />
        </Suspense>
        <output ref={markReady}>loading</output>
      </body>
    </html>
  );
}
