import Workspace from "../components/workspace";

export default function Page() {
  return (
    <>
      <header className="app-header">
        <div className="brand" aria-label="Sonuum">
          <span className="brand-mark" aria-hidden="true">
            <i /><i /><i /><i /><i /><i /><i />
          </span>
          <span>Sonuum</span>
        </div>
        <span className="local-mode"><span aria-hidden="true" /> Runs locally</span>
      </header>
      <Workspace />
    </>
  );
}
