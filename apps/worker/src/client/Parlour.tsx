import type { ReactNode } from "react";
import { GoblinAvatar, GoblinStage } from "./Goblin";

interface Props {
  stepLabel: string;
  ribbon: string;
  speaking: boolean;
  thinking?: boolean;
  compactMobile?: boolean;
  children: ReactNode;
}

/**
 * The persistent parlour shell shared by the picker and the chat: masthead, a sticky left stage
 * with the bobbing goblin and his speech ribbon (collapsing to a horizontal strip on mobile chat),
 * and a right panel slot for the active view.
 */
export function Parlour({
  stepLabel,
  ribbon,
  speaking,
  thinking = false,
  compactMobile = false,
  children,
}: Props) {
  return (
    <div className="shell">
      <div className="shell__inner">
        <header className="masthead">
          <div className="brand">
            <div className="emblem">
              <div className="emblem__dot" />
            </div>
            <h1 className="wordmark">
              <span>The Goblin's</span>
              <span>Game Parlour</span>
            </h1>
          </div>
          <div className="masthead__meta">
            <p className="masthead__tag">
              Rules, kept
              <br />
              by a goblin
            </p>
            <div className="steppill">{stepLabel}</div>
          </div>
        </header>

        <main className="stagewrap">
          <section className={compactMobile ? "stage-col stage-col--compact" : "stage-col"}>
            <div className="stage">
              <div className="stage__halftone" aria-hidden="true" />
              <span className="stage__spark" aria-hidden="true">
                ✦
              </span>
              <span className="stage__spark stage__spark--tw" aria-hidden="true">
                ✦
              </span>
              <GoblinStage speaking={speaking} thinking={thinking} />
            </div>

            <div className="ribbon">
              <div className="ribbon__tail" aria-hidden="true" />
              <GoblinAvatar className="ribbon__mini" />
              <div className="ribbon__body">
                <div className="ribbon__label">◆ The Goblin says</div>
                <p className="ribbon__text">{ribbon}</p>
              </div>
            </div>
          </section>

          <section className="panel-col">{children}</section>
        </main>
      </div>
    </div>
  );
}
