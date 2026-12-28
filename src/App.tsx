import { AppShell, clearToasts, Icon, IconButton, Tab, TabList, TabPanel, Tabs, Toaster, useTheme } from '@glitchful-dev/ds-ui';
import { useEffect, useState, type ComponentType } from 'react';
import { Images } from './tools/Images';
import { Merge } from './tools/Merge';
import { Pages } from './tools/Pages';
import { Password } from './tools/Password';
import { Scan } from './tools/Scan';

type Entry = { id: string; tab: string; title: string; about: string; Tool: ComponentType<{ active: boolean; asked: boolean }> };

// The first one opens when the address names none.
const TOOLS: Entry[] = [
  { id: 'scan', tab: 'Scan', title: 'Scan to PDF', about: 'Take pictures of paper pages. Each one is found, straightened and cleaned up, and becomes a page of a PDF you can search.', Tool: Scan },
  { id: 'merge', tab: 'Merge', title: 'Merge PDFs', about: 'Join two or more PDFs into one. Bookmarks, links and form fields are kept.', Tool: Merge },
  { id: 'pages', tab: 'Pages', title: 'Arrange pages', about: 'Reorder, rotate, remove, extract or split the pages of a PDF.', Tool: Pages },
  { id: 'images', tab: 'Images', title: 'Images to PDF', about: 'Put photos, scans and screenshots into one PDF.', Tool: Images },
  { id: 'password', tab: 'Password', title: 'Add or remove a password', about: 'Lock a PDF with a password, or save an unlocked copy of one you can open.', Tool: Password },
];

const fromHash = () => TOOLS.find((t) => `#${t.id}` === location.hash)?.id ?? TOOLS[0].id;

export function App() {
  const [tool, setTool] = useState(fromHash);
  /** Whether someone chose this tool, or it is just what the site opens with. */
  const [asked, setAsked] = useState(() => location.hash === `#${tool}`);
  const { effective, setChoice } = useTheme();
  const other = effective === 'dark' ? 'light' : 'dark';

  // An Undo belongs to the tool it came from.
  useEffect(() => {
    clearToasts();
  }, [tool]);

  useEffect(() => {
    const follow = () => {
      setTool(fromHash());
      setAsked(true);
    };
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);

  return (
    <AppShell
      header={
        <>
          <img className="logo" src="/favicon.svg" alt="" />
          <h1 className="app-title">PDF Utils</h1>
          <span className="ds-spacer" />
          <IconButton label={`Switch to ${other} theme`} onClick={() => setChoice(other)}>
            <Icon name={effective === 'dark' ? 'sun' : 'moon'} />
          </IconButton>
        </>
      }
    >
      <div className="page">
        <p className="promise">
          <strong>Your files never leave this device.</strong> Everything happens in the browser: nothing is uploaded, and there is no server to
          upload to.
        </p>
        <Tabs
          value={tool}
          keepMounted
          onValueChange={(next) => {
            setTool(next);
            setAsked(true);
            history.replaceState(null, '', `#${next}`);
          }}
        >
          <TabList aria-label="Tools">
            {TOOLS.map(({ id, tab }) => (
              <Tab key={id} value={id}>
                {tab}
              </Tab>
            ))}
          </TabList>
          {TOOLS.map(({ id, title, about, Tool }) => (
            <TabPanel key={id} value={id}>
              <section className="tool" aria-labelledby={`${id}-title`}>
                <div>
                  <h2 id={`${id}-title`}>{title}</h2>
                  <p className="ds-muted">{about}</p>
                </div>
                <Tool active={tool === id} asked={asked} />
              </section>
            </TabPanel>
          ))}
        </Tabs>
        <footer className="footer ds-muted">
          Open source on <a href="https://github.com/glitchful-dev/pdf-utils">GitHub</a>
        </footer>
      </div>
      <Toaster />
    </AppShell>
  );
}
