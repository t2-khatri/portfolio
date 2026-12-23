import type { ReactNode } from "react";
import { about, contact, games, projects, site, threeD, videos } from "../content";
import type { StopId } from "./stops";

const Out = ({ href, children }: { href: string; children: ReactNode }) => (
  <a className="w-link" href={href} target="_blank" rel="noreferrer">{children}</a>
);

const [building, unity, nest] = threeD.pieces;

// What opens at each place. All the words come from content.ts, the same as the page version.
export const panels: Record<StopId, () => ReactNode> = {
  robot: () => (
    <>
      <img src={threeD.lead.image} alt={threeD.lead.caption} />
      <h2>{threeD.lead.title}</h2>
      <p className="w-meta">{threeD.lead.tool}</p>
      <p>{threeD.lead.caption}</p>
      <img src={building.image} alt="The robot in the Maya viewport" />
      <h3>{building.title}</h3>
      <p>{building.description}</p>
      <p className="w-meta">{building.role}</p>
    </>
  ),
  chest: () => (
    <>
      <video src={unity.video} poster={unity.image} controls muted autoPlay loop playsInline />
      <h2>{unity.title}</h2>
      <p className="w-meta">{unity.tag}</p>
      <p>{unity.description}</p>
      <p className="w-meta">{unity.role}</p>
    </>
  ),
  willow: () => (
    <>
      <video src={nest.video} poster={nest.image} controls muted autoPlay loop playsInline />
      <h2>{nest.title}</h2>
      <p className="w-meta">{nest.tag}</p>
      <p>{nest.description}</p>
      <p className="w-meta">{nest.role}</p>
    </>
  ),
  cinema: () => (
    <>
      <h2>Behind the camera</h2>
      <p>{videos.intro}</p>
      <ul>
        {videos.films.map((f) => (
          <li key={f.title}>
            <h3>{f.title}</h3>
            <p>{f.role}. {f.meta}</p>
            <Out href={f.href}>Watch on YouTube</Out>
          </li>
        ))}
      </ul>
      <p className="w-links">
        <Out href={videos.channel}>Roka Is On channel</Out>
        <Out href={videos.preproduction.href}>{videos.preproduction.label}</Out>
      </p>
    </>
  ),
  arcade: () => (
    <>
      <h2>Games I have made</h2>
      <ul>
        {games.map((g) => (
          <li key={g.title}>
            <h3>{g.title}</h3>
            <p>{g.line}</p>
            {g.link && (
              <p className="w-links">
                {g.play && <Out href={g.play}>Play it</Out>}
                <Out href={g.link.href}>{g.link.label}</Out>
              </p>
            )}
          </li>
        ))}
      </ul>
    </>
  ),
  market: () => (
    <>
      <h2>Things I have built</h2>
      <ul>
        {projects.map((p) => (
          <li key={p.title}>
            <h3>{p.title}</h3>
            <p className="w-meta">{p.tag}, {p.year}</p>
            <p>{p.description}</p>
            {p.links.length > 0 && <p className="w-links">{p.links.map((l) => <Out key={l.href} href={l.href}>{l.label}</Out>)}</p>}
          </li>
        ))}
      </ul>
    </>
  ),
  home: () => (
    <>
      <h2>Hello, I am Jeewan</h2>
      {about.paragraphs.map((t) => <p key={t}>{t}</p>)}
      <p><strong>{about.line}</strong></p>
      <h3>{contact.heading}</h3>
      <p>{contact.text}</p>
      <p><a className="w-btn" href={`mailto:${site.email}`}>{site.email}</a></p>
      <p className="w-links"><Out href={site.github}>GitHub</Out><Out href={videos.channel}>YouTube</Out></p>
      <p className="w-meta">Credited on earlier work as {site.creditedAs}.</p>
    </>
  ),
};
