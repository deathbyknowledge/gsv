import { useState } from "preact/hooks";
import { useQuery } from "../../../services/navigation/viewQueries";
import { Alert } from "../../../components/ui/Alert";
import { Button } from "../../../components/ui/Button";
import { LoadingState } from "../../../components/ui/Spinner";
import { Surface } from "../../../components/ui/Surface";
import { Tag } from "../../../components/ui/Tag";
import { gatewayHttpOrigin } from "../../../services/platform/gatewayOrigin";
import { useGateway } from "../../../services/gateway/GatewayProvider";
import { clearFirstRunMessenger, readFirstRunMessenger } from "../../../services/session/installationOnboarding";
import { useT, type TextKey } from "../../../i18n/locale";
import { INSTRUMENT_MESSENGERS_KEY } from "../wire/queryKeys";
import { loadMessengerConnections } from "../settings/messengerConnectionsService";
import { MessengerCard } from "../settings/messengers/MessengerCard";
import type { MessengerChoice } from "../settings/messengers/messengerChat";
import { MessengerSteps } from "../settings/messengers/MessengerSteps";
import { MessengerIcon } from "./MessengerIcon";
import { messengerUnavailable } from "../../../services/deployment";

const MESSENGERS: ReadonlyArray<{ id: MessengerChoice; name: string; sub: TextKey }> = [
  { id: "whatsapp", name: "WhatsApp", sub: "onboarding.surface.whatsappSub" },
  { id: "telegram", name: "Telegram", sub: "onboarding.surface.telegramSub" },
  { id: "imessage", name: "iMessage", sub: "onboarding.surface.imessageSub" },
];

type Props = {
  ownerUid: number;
  completing: boolean;
  completeError: boolean;
  onComplete: () => Promise<void>;
};

/**
 * The last onboarding step, standing in front of the chat: where does this person want to message Ship?
 * Each choice is a section like Settings › Messengers, without the "nothing connected" line: this is a
 * first run. A messenger pairs right here, through the same flow Settings uses (which names the countries
 * WhatsApp cannot reach), and Ship says hello there once it connects; "continue here" completes at once. When the
 * messenger inventory cannot be loaded the screen says so and offers a retry, rather than passing the
 * failure off as a deployment without messengers; continuing here stays possible, since Settings can connect one later.
 * Someone who signed up from a messenger has answered already: they get only the way back to it, until they ask for
 * the other choices.
 */
export function FirstRunScreen({ ownerUid, completing, completeError, onComplete }: Props) {
  const t = useT();
  const { client, connected } = useGateway();
  const [open, setOpen] = useState<MessengerChoice | null>(null);
  const [arrivedFrom, setArrivedFrom] = useState(readFirstRunMessenger);
  const connections = useQuery({
    queryKey: [...INSTRUMENT_MESSENGERS_KEY, ownerUid],
    queryFn: () => loadMessengerConnections(client, ownerUid),
    enabled: connected,
  });
  const offered = MESSENGERS.filter(({ id }) => {
    const adapter = connections.data?.adapters.find((entry) => entry.adapter === id);
    return adapter?.enabled === true && adapter.supportsPairing && adapter.canLink;
  });
  const busy = completing || !connected;
  const available = offered.filter(({ id }) => !messengerUnavailable(id));
  const finish = () => { clearFirstRunMessenger(); void onComplete(); };
  const isLinked = (id: MessengerChoice) => connections.data?.links.some((link) => link.adapter === id) === true;
  const refreshLinks = () => { void connections.refetch(); };

  /* the hint stays until they choose, so a page the phone reloads behind the messenger is this one again */
  const arrival = (connections.isPending ? MESSENGERS : offered).find(({ id }) => id === arrivedFrom && !messengerUnavailable(id));
  if (arrival) return <section class="first-run is-direct" aria-labelledby="first-run-title">
    <Surface level={2} class="first-run-direct">
      <MessengerIcon id={arrival.id} size={40} />
      <h1 id="first-run-title">{t("onboarding.surface.ready")}</h1>
      <p class="first-run-lead">{new URL(gatewayHttpOrigin()).host}</p>
      {completeError && <Alert variant="error" text={t("onboarding.surface.failed")} />}
      <MessengerSteps adapter={arrival.id} name={arrival.name} linked={isLinked(arrival.id)} disabled={busy || connections.isPending} direct links={connections.data?.links}
        onRefreshLinks={refreshLinks} doneLabel={t("onboarding.surface.openChatHere")} onFinish={finish} />
      {/* a connection still being finished keeps the way out */}
      {!connections.data?.links.some((link) => link.adapter === arrival.id && link.linkedAt !== undefined) && <Button variant="link" tone="neutral" label={t("onboarding.surface.otherOptions")} disabled={busy}
        onClick={() => { clearFirstRunMessenger(); setArrivedFrom(null); }} />}
    </Surface>
  </section>;

  return <section class="first-run" aria-labelledby="first-run-title">
    <div class="first-run-panel">
      <h1 id="first-run-title">{t("onboarding.surface.title")}</h1>
      <p class="first-run-lead">{t("onboarding.surface.lead", { address: new URL(gatewayHttpOrigin()).host })}</p>
      {completeError && <Alert variant="error" text={t("onboarding.surface.failed")} />}
      {connections.isPending && connected && <LoadingState variant="panel">{t("onboarding.surface.loading")}</LoadingState>}
      {connections.isError && <Alert variant="error" text={t("onboarding.surface.loadFailed")}>
        <Button variant="secondary" label={t("common.tryAgain")} disabled={!connected || connections.isFetching} onClick={() => { void connections.refetch(); }} />
      </Alert>}

      {offered.length > 0 && <div class="first-run-cards">
        {offered.map(({ id, name, sub }) => {
          const linked = isLinked(id);
          const unavailable = messengerUnavailable(id);
          const expanded = !unavailable && open === id;
          return <MessengerCard key={id} id={id} name={name} sub={t(sub)} icon={<MessengerIcon id={id} size={24} />}
            action={linked || unavailable ? undefined : t("onboarding.surface.chatOn", { name })} primary={!unavailable && available[0]?.id === id && open === null}
            status={unavailable ? <Tag tone="warn" label={t("settings.unavailableOption", { value: name })} /> : linked && <Tag tone="online" dot label={t("onboarding.surface.connectedSub")} />}
            expanded={expanded} disabled={busy || unavailable} onToggle={() => { if (!unavailable) setOpen(expanded ? null : id); }}>
            {expanded && <MessengerSteps adapter={id} name={name} linked={linked} disabled={busy} links={connections.data?.links}
              onRefreshLinks={refreshLinks} doneLabel={t("onboarding.surface.openChatHere")} onFinish={finish} />}
          </MessengerCard>;
        })}
        <p class="first-run-note">{t("onboarding.surface.messengerPrivacy")}</p>
      </div>}

      <div class="first-run-continue">
        {/* without a messenger to choose, the chat is the way on rather than a skip */}
        {!connections.isPending && available.length === 0
          ? <Button variant="primary" label={t("onboarding.surface.openChat")} disabled={busy} onClick={finish} />
          /* "here" is the client the first run is finishing in */
          : <Button variant="secondary" label={t("onboarding.surface.skip")} disabled={busy} onClick={finish} />}
      </div>
    </div>
  </section>;
}
