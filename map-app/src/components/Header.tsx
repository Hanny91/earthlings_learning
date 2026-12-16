import { signOut } from '../auth';
import { config } from '../config';
import { errorMessage } from '../errors';
import { useAuth } from '../hooks/useAuth';
import { useNotice } from './Notices';

interface HeaderProps {
  onSignIn: () => void;
  onOrganisations: () => void;
}

/** Link back to the main site (when a logo or site name is set), title, and sign-in state. */
export function Header({ onSignIn, onOrganisations }: HeaderProps) {
  const user = useAuth();
  const notice = useNotice();

  return (
    <header className="site-header">
      {(config.logoUrl || config.siteName) && (
        <a className="site-header__home" href="/">
          {config.logoUrl && <img src={config.logoUrl} alt="" className="site-header__logo" />}
          {config.siteName && <span>{config.siteName}</span>}
        </a>
      )}
      <h1 className="site-header__title">Survey Map</h1>
      <div className="site-header__account">
        {user ? (
          <>
            <span className="site-header__user">{user.name || user.email}</span>
            <button type="button" className="button button--small" onClick={onOrganisations}>
              Organisations
            </button>
            <button
              type="button"
              className="button button--small"
              onClick={() => signOut().catch((error) => notice(errorMessage(error), 'error'))}
            >
              Sign out
            </button>
          </>
        ) : (
          <button type="button" className="button button--small" onClick={onSignIn}>
            Sign in
          </button>
        )}
      </div>
    </header>
  );
}
