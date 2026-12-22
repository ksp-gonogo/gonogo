#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif
using System.Collections.Generic;

namespace Sitrep.Contract;

/// <summary>
/// Which kind of condition a SCET alarm watches for.
///
/// <para>Every alarm has a vantage (see <see cref="ScetAlarm.Vantage"/>), so a
/// kind says only what is watched. A
/// threshold follows a dotted path to a number; a contract parameter, which
/// sits in a list no path can index, finds its contract and objective by
/// id and title.</para>
/// </summary>
/// <category>Alarms</category>
#if SITREP_CODEGEN
[TsEnum]
#endif
[SitrepContract]
public enum ScetAlarmConditionKind
{
    /// <summary>An instant on the craft's own clock, as a universal time.</summary>
    Time,

    /// <summary>
    /// A value aboard the craft crossing a number the operator chose, compared
    /// against the reading the game actually holds rather than against the one
    /// the command centre has been told.
    ///
    /// <para>Only the game can check this. A time alarm needs only a clock,
    /// which a client has; a threshold needs the craft's true state, which
    /// reaches the ground a signal delay late and by then no longer says whether
    /// the craft is above 100 km now.</para>
    /// </summary>
    Threshold,

    /// <summary>
    /// One objective of one contract reaching a state the operator chose, as
    /// <c>career.status.contracts</c> reports it.
    ///
    /// <para>Level rather than edge, like the threshold: an objective already
    /// in its target state when the alarm is set is a condition that holds.
    /// An objective that finishes its contract, completing or failing it, is
    /// read from the recently completed or failed contracts, so it still comes
    /// due. A contract that finished with the objective in another state, or
    /// that left the career any other way, makes the alarm
    /// <see cref="ScetAlarmState.Unreachable"/>.</para>
    /// </summary>
    ContractParameter,

    /// <summary>
    /// A Topic's own universal time, followed as it moves: the warp stops
    /// <see cref="ScetAlarmCondition.LeadSeconds"/> before the instant the
    /// Topic currently publishes and the alarm fires when the clock reaches it.
    ///
    /// <para>The instant is read again on every tick, so an alarm on "the next
    /// project to finish" re-aims by itself when a shorter project overtakes
    /// the one it was following, with nobody watching and no client to re-arm
    /// it. While the field is absent or null the condition is unmet and the
    /// alarm stays armed. Always judged on the craft's own clock, at the
    /// subject's vantage.</para>
    /// </summary>
    TopicInstant,
}

/// <summary>
/// How a threshold condition compares the reading to the operator's number.
///
/// <para>The same six the client's own alarm list offers, so an alarm set on
/// the command vantage and the same alarm set on the craft's clock mean the
/// same thing and can be checked against each other at zero delay.</para>
/// </summary>
/// <category>Alarms</category>
#if SITREP_CODEGEN
[TsEnum]
#endif
[SitrepContract]
public enum ScetAlarmThresholdOp
{
    /// <summary>Reading is greater than the threshold.</summary>
    GreaterThan,

    /// <summary>Reading is greater than or equal to the threshold.</summary>
    GreaterThanOrEqual,

    /// <summary>Reading is less than the threshold.</summary>
    LessThan,

    /// <summary>Reading is less than or equal to the threshold.</summary>
    LessThanOrEqual,

    /// <summary>
    /// Reading equals the threshold exactly.
    ///
    /// <para>Rarely what is wanted on a continuous value: readings are
    /// samples, and under warp they are thousands of game-seconds apart, so a
    /// craft can pass straight through the value without one landing on it. An
    /// inequality is almost always the condition an operator means.</para>
    /// </summary>
    Equal,

    /// <summary>Reading differs from the threshold. The inverse of <see cref="Equal"/>, and just as much a knife edge on anything continuous.</summary>
    NotEqual,
}

/// <summary>
/// Where a SCET alarm has got to.
///
/// <para><see cref="Fired"/> is reached once and stays: an alarm whose
/// condition keeps holding does not stop the warp again.</para>
/// </summary>
/// <category>Alarms</category>
#if SITREP_CODEGEN
[TsEnum]
#endif
[SitrepContract]
public enum ScetAlarmState
{
    /// <summary>Watching. The condition has not been met.</summary>
    Armed,

    /// <summary>The condition was met, warp was stopped, and the notice went out.</summary>
    Fired,

    /// <summary>
    /// The condition can never be met: the craft a threshold or a followed
    /// instant watches no longer exists, or a contract objective's contract
    /// finished with it in another state or left the career.
    ///
    /// <para>A time condition never reaches this: it has no subject to lose,
    /// because universal time belongs to the game. Show such a row as dead
    /// rather than as pending.</para>
    /// </summary>
    Unreachable,

    /// <summary>
    /// The player switched to a different craft before the alarm came due, so it
    /// will never fire. An alarm belongs to the craft being flown when it was
    /// set, whatever its condition reads, and a switch ends every alarm still
    /// watching. A kerbal on EVA counts as the craft they stepped out of.
    /// </summary>
    Cancelled,

    /// <summary>
    /// The copy of this alarm in the game's own alarm clock (see
    /// <see cref="ScetAlarm.GameAlarmId"/>) was deleted in the game, so the
    /// alarm is deleted too. Remove the row. Arming the same id again is
    /// refused while the game holds this row.
    /// </summary>
    DeletedInGame,
}

/// <summary>
/// What a SCET alarm watches for, on the craft's own clock.
///
/// <para>Every field is always present, and <see cref="Kind"/> says which of
/// them carry meaning; the rest sit at their defaults and are ignored. For <see cref="ScetAlarmConditionKind.Time"/> that is
/// <see cref="Ut"/> and <see cref="LeadSeconds"/>; for
/// <see cref="ScetAlarmConditionKind.Threshold"/> it is <see cref="Topic"/>,
/// <see cref="FieldPath"/>, <see cref="Op"/>, <see cref="Threshold"/> and
/// <see cref="SustainSeconds"/>; for
/// <see cref="ScetAlarmConditionKind.ContractParameter"/> it is
/// <see cref="ContractId"/>, <see cref="ParameterTitle"/>,
/// <see cref="TargetState"/> and <see cref="SustainSeconds"/>; for
/// <see cref="ScetAlarmConditionKind.TopicInstant"/> it is <see cref="Topic"/>,
/// <see cref="FieldPath"/> (a universal time) and <see cref="LeadSeconds"/>,
/// and <see cref="Ut"/> is filled in by the simulation with the instant it last
/// read.</para>
/// </summary>
/// <category>Alarms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class ScetAlarmCondition
{
    /// <summary>
    /// Which kind of condition this is, and so which of the other fields carry
    /// meaning. The rest are left at their defaults and ignored.
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public ScetAlarmConditionKind Kind { get; set; } = ScetAlarmConditionKind.Time;

    /// <summary>
    /// The instant the alarm is set for, as a universal time on the craft's
    /// clock rather than on the clock the command centre is reading. For a
    /// <see cref="ScetAlarmConditionKind.TopicInstant"/> it is the instant the
    /// simulation last read from the Topic, written by it and ignored on arm.
    ///
    /// <para>The difference between the two is the one-way signal delay, which
    /// changes as the craft moves. This field is the instant itself, compared
    /// against the game's own clock every tick, so it stays right however the
    /// distance changes between setting the alarm and its firing.</para>
    /// </summary>
    [SitrepUnit(Units.UniversalTime)]
    public double Ut { get; set; }

    /// <summary>
    /// How long before <see cref="Ut"/> warp is stopped, in seconds, so the
    /// operator has real time in hand before the instant they set the alarm for.
    /// Zero stops the warp at the instant itself.
    ///
    /// <para>Warp halts at <c>Ut - LeadSeconds</c>, and the alarm fires at
    /// <c>Ut</c>.</para>
    /// </summary>
    [SitrepUnit(Units.Seconds)]
    public double LeadSeconds { get; set; }

    /// <summary>
    /// Threshold and topic instant: the Topic whose payload carries the value to watch, as
    /// the client spells a Topic (<c>"vessel.flight"</c>).
    ///
    /// <para>A Topic and a path into it address a reading the way the wire
    /// does, so an operator can point at a value they can already see on
    /// screen.</para>
    /// <internal>
    /// Not one flat key: the client's flat key space has no meaning to the
    /// simulation, which holds Topics and the payloads it builds for them.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string Topic { get; set; } = "";

    /// <summary>
    /// Threshold and topic instant: the dotted path to the value inside
    /// <see cref="Topic"/>'s payload (<c>"altitudeAsl"</c>,
    /// <c>"relativePosition.x"</c>). Empty addresses the payload itself, which
    /// is never a number, so it never matches.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string FieldPath { get; set; } = "";

    /// <summary>Threshold only: how the reading is compared to <see cref="Threshold"/>.</summary>
    [SitrepUnit(Units.Enumeration)]
    public ScetAlarmThresholdOp Op { get; set; } = ScetAlarmThresholdOp.GreaterThan;

    /// <summary>
    /// Threshold only: the number the operator chose, in whatever unit
    /// <see cref="FieldPath"/> is published in.
    ///
    /// <para>It has no unit of its own: the same field is metres for one alarm
    /// and kilonewtons for the next. To render it, use the unit of the field it
    /// names, from that channel's schema.</para>
    /// </summary>
    [SitrepUnit(Units.NotApplicable)]
    public double Threshold { get; set; }

    /// <summary>
    /// Threshold and contract parameter: how long the condition must hold, in
    /// seconds, before the alarm fires. Zero fires on the first reading that
    /// matches.
    ///
    /// <para><b>Warp is stopped at the first match, not at the fire.</b> A
    /// condition that matches once and then stops matching has therefore still
    /// stopped the warp.
    /// <internal>A sustain window is a span of the craft's time, and under warp
    /// one tick covers thousands of seconds of it, so a window measured across
    /// warped ticks would be satisfied by two samples. Stopping first gives the
    /// window real ticks to be measured over, and is the fail-safe side to err
    /// on.</internal></para>
    /// </summary>
    [SitrepUnit(Units.Seconds)]
    public double SustainSeconds { get; set; }

    /// <summary>
    /// Contract parameter only: the contract's id, as
    /// <c>career.status.contracts.active</c> carries it.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string ContractId { get; set; } = "";

    /// <summary>
    /// Contract parameter only: the objective's title within that contract,
    /// matched exactly. The first objective with the title is the one watched.
    /// </summary>
    [SitrepUnit(Units.Text)]
    public string ParameterTitle { get; set; } = "";

    /// <summary>Contract parameter only: the state the objective must reach.</summary>
    [SitrepUnit(Units.Enumeration)]
    public KspParameterState TargetState { get; set; } = KspParameterState.Complete;
}

/// <summary>
/// What a SCET alarm's onboard action does to the craft when the alarm fires.
///
/// <para>A typed member for each stock singleton and one for every custom
/// group, so no name ever crosses the wire. A player may call a custom group
/// "Stage", and two custom groups may share a name, so a name is not an
/// identity: a custom group is addressed by its index in
/// <see cref="ScetAlarmAction.Group"/>, and cannot be read as the stage
/// command however it is labelled.</para>
/// </summary>
/// <category>Alarms</category>
#if SITREP_CODEGEN
[TsEnum]
#endif
[SitrepContract]
public enum ScetAlarmActionKind
{
    /// <summary>Toggle the custom action group whose index is <see cref="ScetAlarmAction.Group"/>.</summary>
    ActionGroup,

    /// <summary>Activate the next stage.</summary>
    Stage,

    /// <summary>Toggle SAS.</summary>
    Sas,

    /// <summary>Toggle RCS.</summary>
    Rcs,

    /// <summary>Toggle the lights.</summary>
    Lights,

    /// <summary>Toggle the landing gear.</summary>
    Gear,

    /// <summary>Toggle the brakes.</summary>
    Brakes,

    /// <summary>Toggle the abort action group.</summary>
    Abort,
}

/// <summary>
/// One thing the craft does in the frame its alarm fires, as a flight computer
/// would: evaluated aboard, fired aboard, acted aboard.
///
/// <para>Held only by an alarm read at its own subject's vantage.
/// <c>alarm.scet.arm</c> refuses actions on an alarm judged against what a
/// command centre has been told, since acting on the craft in that frame would
/// carry the ground's decision to it faster than light. A ground-side alarm's
/// action travels as an ordinary command instead.</para>
///
/// <para>Every kind but <see cref="ScetAlarmActionKind.Stage"/> toggles,
/// against the state the craft reports at the moment of the fire, which is
/// what pressing the group's key does.</para>
/// </summary>
/// <category>Alarms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class ScetAlarmAction
{
    /// <summary>
    /// What the action does: a stock singleton such as staging or SAS, or the
    /// custom group named by <see cref="Group"/>.
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public ScetAlarmActionKind Kind { get; set; } = ScetAlarmActionKind.ActionGroup;

    /// <summary>
    /// <see cref="ScetAlarmActionKind.ActionGroup"/> only: the custom group's
    /// 1-based index, as <c>vessel.control.setActionGroup</c> takes it. Zero for
    /// every other kind.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public int Group { get; set; }
}

/// <summary>
/// One SCET alarm (an alarm on the craft's own clock, spacecraft event time) as
/// the game holds it: the <c>alarm.activeList</c> Topic is a bare array of these.
///
/// <para>The roster exists so an operator can see which alarms are still set
/// after a reconnect, and so a client can remove an entry it no longer
/// remembers. Every alarm still armed is written to the save, so loading a save
/// puts back the alarms it held when it was made, as it does the game's own.
/// It is a list of what somebody asked for, not a reading of any craft, so the
/// channel is not delayed by signal delay.</para>
/// <internal>
/// Held by <c>Sitrep.Host.Alarms.ScetAlarmRoster</c>, published by
/// <c>Gonogo.KSP.ScetAlarmUplink</c> and saved by
/// <c>Gonogo.KSP.GameAlarmLinkScenario</c>. A client that holds an alarm arms it
/// again after a load, so its own list stays the one the operator edits.
/// Published raw, so <c>JsonWriter.AppendScetAlarm</c> is what puts it on the
/// wire.
/// </internal>
/// </summary>
/// <category>Alarms</category>
/// <categoryDescription>
/// Alarms that stop time warp when a time arrives or a value crosses a threshold.
/// A SCET alarm (spacecraft event time) is judged by the game on the craft's own
/// clock, not on the time a command centre reads after signal delay. The
/// <c>Scet*</c> types here are what the game holds and publishes once it is set:
/// what each alarm watches for, what the craft does when it fires, how far it
/// has got, and which Topics a threshold may be set against.
/// </categoryDescription>
[SitrepContract]
[SitrepTopic("alarm.activeList", isArray: true, DisplayName = "Alarms")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class ScetAlarm
{
    /// <summary>
    /// The client's own id for the alarm, minted where the alarm was created and
    /// carried unchanged. Setting an alarm under an id already held replaces it,
    /// so repeating <c>alarm.scet.arm</c> is idempotent and a reconnect cannot
    /// duplicate a row.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string Id { get; set; } = "";

    /// <summary>What the operator called it. Echoed so a roster row a client no longer recognises can still be named on screen.</summary>
    [SitrepUnit(Units.Text)]
    public string Name { get; set; } = "";

    /// <summary>
    /// The command centre the <c>alarm.scet.arm</c> command was sent from, as a
    /// <c>commandCentre.roster</c> id.
    ///
    /// <para>Who asked for the alarm, never where it is read: that is
    /// <see cref="Vantage"/>. A screen at a different vantage gets this field
    /// in full, unlike the condition and target, which would tell it about a
    /// craft before the signal delay from that craft has passed (see
    /// <see cref="Withheld"/>).</para>
    /// <internal>
    /// Resolved by the engine from where the command entered
    /// (<c>AddVantageCommandHandler</c>) rather than taken from the command's
    /// arguments. The dispatch vantage it resolves from is either the session's
    /// <c>SelectedVantage</c> or the per-command override on the request
    /// envelope, and both are client-supplied, so neither is trusted: each is
    /// checked against <c>ChannelEngine.IsSelectableVantage</c>, which requires a
    /// currently-active command centre (or the always-allowed default). A
    /// set-vantage naming anything else keeps the prior vantage, and a command
    /// override naming anything else is refused with <c>unknownVantage</c>
    /// rather than falling back, so this can only ever name a centre that was
    /// real when the alarm was set.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string ArmedBy { get; set; } = "";

    /// <summary>
    /// The place whose knowledge the condition is read against, and therefore
    /// the place that decides when this alarm comes due. A
    /// <c>commandCentre.roster</c> id (<c>"ground:&lt;name&gt;"</c>,
    /// <c>"vessel:&lt;guid&gt;"</c>). An empty vantage in the command is resolved
    /// to the alarm's own <see cref="Subject"/> when the alarm is set.
    ///
    /// <para>A vantage that is the subject reads the craft's true state, so the
    /// alarm comes due at the instant the condition is met. Any other vantage
    /// reads what that place has been told, which is a signal delay old and
    /// different everywhere, so the same condition comes due there after that
    /// place's signal delay. Every vantage sees the alarm come due; only the
    /// time differs.</para>
    ///
    /// <para>This is not the sender: <see cref="ArmedBy"/> says where the
    /// command came from and nothing else. An operator at one centre may ask
    /// when another centre will know, which where the command entered cannot
    /// express.</para>
    ///
    /// <para>A vantage is a place, not a connection: two operators sharing a
    /// command centre share its knowledge and its result.</para>
    ///
    /// <para>This empty-means-subject default belongs to the
    /// <c>alarm.scet.arm</c> command.</para>
    /// <internal>
    /// A request made through the SDK's <c>useAlarmRequest</c> that names no
    /// vantage is judged on the command centre's, as the SDK's
    /// <c>UplinkAlarmVantage</c> describes.
    /// Taken from the command's arguments rather than resolved from where the
    /// command entered, which is the opposite of <see cref="ArmedBy"/>.
    /// <c>Sitrep.Host.Alarms.ScetAlarmVantage</c> holds the rule, and
    /// which of the two readers an entry gets follows from it.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string Vantage { get; set; } = "";

    /// <summary>
    /// What the condition is about: <c>"vessel:&lt;guid&gt;"</c> for a craft, or
    /// <c>"game"</c> for something the whole game shares. The same
    /// vocabulary <c>meta.source</c> uses.
    ///
    /// <para>A time condition is always <c>"game"</c>: universal time is the
    /// game's, and a clock has no craft to belong to. A threshold names the
    /// craft, and this is what stops it re-aiming without notice when the player
    /// switches vessels: the game compares this against the
    /// <c>meta.source</c> stamped on the payload it read, and a reading about
    /// somebody else's craft is ignored.</para>
    ///
    /// <para>A threshold on something the save owns rather than a craft is
    /// <c>"game"</c> too, such as <c>career.status</c>, and so is one on a Topic
    /// an Uplink contributes about the save.</para>
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string Subject { get; set; } = "game";

    /// <summary>
    /// What the alarm watches for, as it was set, or <c>null</c> when
    /// <see cref="Withheld"/> is true.
    /// </summary>
    public ScetAlarmCondition? Condition { get; set; } = new ScetAlarmCondition();

    /// <summary>
    /// Whether this row reached a session whose vantage is not the one that
    /// armed the alarm, and so carries only what that vantage may know.
    ///
    /// <para>A withheld row keeps <see cref="Id"/>, <see cref="ArmedBy"/>,
    /// <see cref="State"/> and <see cref="FiredAtUt"/>, and carries
    /// <see cref="Condition"/> as <c>null</c> and <see cref="Name"/>,
    /// <see cref="Vantage"/>, <see cref="Subject"/>, <see cref="OnFire"/> and
    /// <see cref="ActsOn"/> empty: what another place is watching would
    /// otherwise reach here faster than light could carry it. A time alarm is
    /// never withheld, because a universal time names no craft and is the same
    /// instant everywhere.</para>
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool Withheld { get; set; }

    /// <summary>
    /// Where the alarm has got to: still watching, fired, unreachable or
    /// cancelled. See <see cref="ScetAlarmState"/>.
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public ScetAlarmState State { get; set; } = ScetAlarmState.Armed;

    /// <summary>
    /// The universal time the alarm fired at, or <c>null</c> until it has
    /// fired. On the craft's clock, like <see cref="ScetAlarmCondition.Ut"/>.
    /// </summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? FiredAtUt { get; set; }

    /// <summary>
    /// What the craft does when this alarm fires, in order. Empty for an alarm
    /// that only stops the warp and says so. See <see cref="ScetAlarmAction"/>.
    /// </summary>
    public List<ScetAlarmAction> OnFire { get; set; } = new();

    /// <summary>
    /// The craft <see cref="OnFire"/> acts on, as <c>"vessel:&lt;guid&gt;"</c>,
    /// or empty while there are no actions.
    ///
    /// <para>The actions run only if this craft is the one being flown when the
    /// alarm fires, and are withheld otherwise: a time condition belongs to the
    /// game rather than to any craft, so after a vessel switch its actions would
    /// otherwise land on whatever happened to be active.</para>
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string ActsOn { get; set; } = "";
    /// <summary>
    /// The <see cref="GameAlarm.Id"/> of this alarm's copy in the game's own
    /// alarm clock, or null when it has none.
    ///
    /// <para>Only an alarm on a universal time is copied into the game, and
    /// only while the game runs an alarm clock. The copy leaves time warp to
    /// this alarm. Deleting either one deletes the other.</para>
    /// </summary>
    [SitrepUnit(Units.Id)]
    public long? GameAlarmId { get; set; }

    /// <summary>
    /// How many times the player has edited this alarm's copy in the game's
    /// own alarm clock (see <see cref="GameAlarmId"/>). Each edit moves this
    /// alarm's <see cref="Name"/> and <see cref="ScetAlarmCondition.Ut"/> to
    /// the copy's title and time, so a client that has not yet taken the
    /// count it last saw can tell the new name and time are the player's and
    /// take them, instead of arming its own over them.
    /// </summary>
    [SitrepUnit(Units.Count)]
    public int GameEdits { get; set; }

    /// <summary>
    /// Whether this alarm came back from a save and no client has armed it
    /// since. A client that holds the alarm arms it again, so its own name and
    /// time, or the player's edit in the game, replace what the save held.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool Restored { get; set; }

    /// <summary>
    /// The save the alarm was armed in, as the game names its folder. Empty
    /// when the game had not named a save yet. A client keeps it with the alarm
    /// and sends it back in <see cref="ScetAlarmArmArgs.Save"/>, so an alarm
    /// made in one save is never armed into another.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string Save { get; set; } = "";

    /// <summary>
    /// Whether this alarm stops time warp when it comes due. True, the default,
    /// stops the warp at the alarm's step-down instant and again when it fires,
    /// and slows it on the way in so the instant is not carried past. False
    /// leaves the warp as the operator set it, for an alarm that is a standing
    /// instruction to the craft and not something to be told of. An alarm that
    /// does not stop warp is also not copied into the game's own alarm clock:
    /// it is not an alarm the player asked to see. Absent from an older save or
    /// client reads as true.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool StopsWarp { get; set; } = true;

    /// <summary>
    /// Whether a copy of this alarm is kept in the game's own alarm clock while
    /// it stops the warp. False keeps an alarm that stops the warp out of the
    /// clock, for an alarm that belongs to a program aboard the craft rather
    /// than to the player's list. Ignored when <see cref="StopsWarp"/> is false,
    /// which is never copied. Absent from an older save or client reads as true.
    /// </summary>
#if SITREP_CODEGEN
    [TsIgnore]
#endif
    [SitrepUnit(Units.Flag)]
    internal bool InGameAlarmClock { get; set; } = true;

    /// <summary>
    /// The <see cref="Id"/> of the alarm this one follows, or empty for none.
    /// An alarm that follows another is not judged until that one has fired:
    /// until then it is waiting, its condition is not read, it does not stop
    /// or slow the warp, and a condition that already holds does not fire it.
    /// An alarm whose leader can never fire (unreachable, cancelled or deleted)
    /// can never fire either.
    /// </summary>
#if SITREP_CODEGEN
    [TsIgnore]
#endif
    [SitrepUnit(Units.Id)]
    internal string After { get; set; } = "";

    /// <summary>
    /// Seconds on the craft's clock, counted from <see cref="ActiveSinceUt"/>,
    /// before the condition is judged at all. Zero judges it from the instant
    /// the alarm becomes active.
    /// </summary>
#if SITREP_CODEGEN
    [TsIgnore]
#endif
    [SitrepUnit(Units.Seconds)]
    internal double AfterSeconds { get; set; }

    /// <summary>
    /// The universal time this alarm became active: the instant the alarm it
    /// follows fired, or for an alarm that follows none, the first tick it was
    /// judged on. Null while it is waiting.
    /// </summary>
#if SITREP_CODEGEN
    [TsIgnore]
#endif
    [SitrepUnit(Units.UniversalTime)]
    internal double? ActiveSinceUt { get; set; }

    /// <summary>
    /// The plan this alarm is a step of, when it reached the craft in an
    /// <c>alarm.scet.plan.upload</c>, or empty for an alarm armed on its own.
    /// A craft holds one plan: the next upload replaces every alarm of it.
    /// </summary>
#if SITREP_CODEGEN
    [TsIgnore]
#endif
    [SitrepUnit(Units.Id)]
    internal string Program { get; set; } = "";

    /// <summary>The <see cref="PlanUploadArgs.Revision"/> that last set this alarm, zero for one armed on its own.</summary>
#if SITREP_CODEGEN
    [TsIgnore]
#endif
    [SitrepUnit(Units.Count)]
    internal int ProgramRevision { get; set; }
}

/// <summary>
/// The notice that an alarm judged on the craft's own clock (a SCET alarm, for
/// spacecraft event time) has fired and the warp has been stopped.
///
/// <para><b>Nothing about the craft.</b> It says which alarm fired and when.
/// The stop is immediate, because warp is; the telemetry is not, and stays a
/// signal delay behind. Readings shown beside this notice may still show the
/// craft as it was minutes ago, so a widget should not treat the notice as a
/// reading: what the craft was doing at <see cref="FiredAtUt"/> arrives with
/// its telemetry.</para>
///
/// <para>The other fields say where it was learned and whether its actions
/// were withheld for want of the right craft; neither is a reading of the
/// craft.</para>
/// <para>The condition is not echoed: for a threshold it would be a claim
/// about the craft ahead of the light that carries it. A client that wants to
/// name the alarm reads the roster.</para>
/// <internal>
/// Published raw: see <c>JsonWriter.AppendScetAlarmFired</c>. The id and the
/// instant are the minimum: the id is the operator's own handle, and the
/// instant is inseparable from the stop, since without it the operator cannot
/// tell which of two alarms stopped them.
/// </internal>
/// </summary>
/// <category>Alarms</category>
[SitrepContract]
[SitrepTopic("alarm.scet.fired", DisplayName = "Fired alarm")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class ScetAlarmFired
{
    /// <summary>Which alarm, as the <see cref="ScetAlarm.Id"/> it was set under.</summary>
    [SitrepUnit(Units.Id)]
    public string Id { get; set; } = "";

    /// <summary>The universal time it fired at, on the craft's clock.</summary>
    [SitrepUnit(Units.UniversalTime)]
    public double FiredAtUt { get; set; }

    /// <summary>
    /// The place that learned it, echoing the alarm's
    /// <see cref="ScetAlarm.Vantage"/>.
    ///
    /// <para>A notice at the subject's own vantage is a fact about the craft at
    /// the instant it happened; a notice anywhere else is a statement about what
    /// that place has been told, true only there.</para>
    /// <internal>
    /// Carried rather than left to the client to look up, because a reader that
    /// has to consult the roster first will act on the wrong notice.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string Vantage { get; set; } = "";

    /// <summary>
    /// Whether the alarm held onboard actions and they were withheld because
    /// the craft named by <see cref="ScetAlarm.ActsOn"/> was not the one being
    /// flown. False for an alarm with no actions.
    ///
    /// <para>Says nothing about how the craft responded to an action that was sent.
    /// That is a fact aboard the craft, and it reaches the ground the way every
    /// other one does, a signal delay later in the craft's own telemetry: this
    /// notice travels at once and must not carry it.</para>
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool ActionsWithheld { get; set; }
}

/// <summary>
/// Register an alarm with the game, or replace
/// one already registered under the same <see cref="Id"/>.
///
/// <para>Never delayed by signal delay: setting an alarm changes nothing aboard
/// the craft, so like <c>time.setWarpIndex</c> it is a control on
/// the game, not a signal to a spacecraft. An alarm can therefore be set for
/// an event less than one signal delay away, and during a blackout.</para>
/// </summary>
/// <category>Command arguments</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepCommand("alarm.scet.arm", Delay = DelayRole.TrueNow)]
public class ScetAlarmArmArgs
{
    /// <summary>
    /// The client's own id for the alarm, echoed as <see cref="ScetAlarm.Id"/>.
    /// An id already held is replaced rather than duplicated.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string Id { get; set; } = "";

    /// <summary>What the operator called the alarm, echoed as <see cref="ScetAlarm.Name"/>.</summary>
    [SitrepUnit(Units.Text)]
    public string Name { get; set; } = "";

    /// <summary>
    /// See <see cref="ScetAlarm.Vantage"/>. Empty is accepted and resolved to
    /// <see cref="Subject"/> when the alarm is set, so the alarm is read at its
    /// own subject.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string Vantage { get; set; } = "";

    /// <summary>See <see cref="ScetAlarm.Subject"/>. Empty is read as <c>"game"</c>.</summary>
    [SitrepUnit(Units.Id)]
    public string Subject { get; set; } = "game";

    /// <summary>
    /// The save the client made the alarm in, as read off
    /// <see cref="ScetAlarm.Save"/>. Empty for an alarm whose save the client
    /// has not been told yet, which is accepted and stamped with the loaded
    /// save. An arm naming a save other than the loaded one is refused with
    /// <see cref="CommandErrorCode.WrongState"/>, and the detail names the
    /// loaded save.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string Save { get; set; } = "";

    /// <summary>What the alarm watches for. See <see cref="ScetAlarmCondition"/>.</summary>
    public ScetAlarmCondition Condition { get; set; } = new ScetAlarmCondition();

    /// <summary>
    /// See <see cref="ScetAlarm.OnFire"/>. Non-empty only where the alarm is read
    /// at its own subject's vantage and that subject is a craft, or the condition
    /// is a time on the game's clock; any other alarm carrying actions is
    /// refused rather than accepted with them dropped.
    /// </summary>
    public List<ScetAlarmAction> OnFire { get; set; } = new();

    /// <summary>
    /// See <see cref="ScetAlarm.ActsOn"/>. A time condition carrying actions
    /// must name the craft the operator means them for. A threshold on a craft
    /// acts on that craft, so empty resolves to its subject and any other craft
    /// is refused.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string ActsOn { get; set; } = "";

    /// <summary>
    /// See <see cref="ScetAlarm.StopsWarp"/>. Absent, or true, is the alarm as
    /// it has always been: it stops the warp. False arms an alarm that does not
    /// stop the warp and is not copied into the game's alarm clock.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool StopsWarp { get; set; } = true;

    /// <summary>Whether a copy of the alarm is kept in the game's own alarm clock while it stops the warp. False keeps it out. Absent reads as true.</summary>
    [SitrepUnit(Units.Flag)]
    public bool InGameAlarmClock { get; set; } = true;

    /// <summary>
    /// The id of the alarm this one follows, or empty for none. An alarm that
    /// follows another is not judged until that one has fired. An alarm naming
    /// itself follows none, and so does one that sends no leader.
    /// Re-arming an active alarm with the same leader keeps the instant it
    /// became active, so a delay or a sustain already running carries on.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string? After { get; set; }

    /// <summary>Seconds on the craft's clock, counted from the instant the alarm becomes active, before its condition is judged. Negative reads as zero.</summary>
    [SitrepUnit(Units.Seconds)]
    public double AfterSeconds { get; set; }
}

/// <summary>
/// Forget the alarm with this id. Succeeds
/// without an error for an id the host does not hold, so a client reconciling its list
/// against the roster never has to ask first.
///
/// <para>Never delayed, like <c>alarm.scet.arm</c>, so removing an alarm is
/// never slower than setting one.</para>
/// </summary>
/// <category>Command arguments</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepCommand("alarm.scet.disarm", Delay = DelayRole.TrueNow)]
public class ScetAlarmDisarmArgs
{
    /// <summary>The <see cref="ScetAlarm.Id"/> of the alarm to remove.</summary>
    [SitrepUnit(Units.Id)]
    public string Id { get; set; } = "";
}

/// <summary>
/// One Topic a SCET (spacecraft event time) threshold alarm may be armed
/// against: a row of the
/// <c>alarm.scet.topics</c> channel.
///
/// <para>The channel is the whole table of what the game can read for a
/// threshold, so a picker offers exactly those Topics, and
/// <c>alarm.scet.arm</c> naming any other is refused. Any listed Topic is
/// usable at any vantage.</para>
///
/// <para>A Topic the table does not list is not addressable even when it is on
/// the wire.</para>
/// <internal>
/// Backed by Sitrep.Host.Alarms.ScetThresholdSources, which is hand-written
/// rather than a tap on the channel loop because that loop skips a Topic nothing
/// subscribes to. The same table gives the engine the set of Topics an armed
/// alarm needs kept on the record. Published raw: see
/// <c>JsonWriter.AppendScetAddressableTopic</c>.
/// </internal>
/// </summary>
/// <category>Alarms</category>
[SitrepContract]
[SitrepTopic("alarm.scet.topics", isArray: true, DisplayName = "Alarm topics")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class ScetAddressableTopic
{
    /// <summary>The Topic id a threshold's condition may name, such as <c>vessel.flight</c>.</summary>
    [SitrepUnit(Units.Id)]
    public string Topic { get; set; } = "";
}

/// <summary>
/// One step of a plan as the craft holds it: the alarm that ends the step,
/// judged aboard. A step follows the step listed before it in
/// <see cref="PlanUploadArgs.Steps"/>, and the first follows none.
/// </summary>
/// <category>Command arguments</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class PlanUploadStep
{
    /// <summary>The client's own id for the step's alarm, echoed as <see cref="ScetAlarm.Id"/>.</summary>
    [SitrepUnit(Units.Id)]
    public string Id { get; set; } = "";

    /// <summary>The step's name, echoed as <see cref="ScetAlarm.Name"/>.</summary>
    [SitrepUnit(Units.Text)]
    public string Name { get; set; } = "";

    /// <summary>What ends the step, judged on the craft's own clock once the step is active. See <see cref="ScetAlarmCondition"/>.</summary>
    public ScetAlarmCondition Condition { get; set; } = new ScetAlarmCondition();

    /// <summary>Seconds after the step becomes active before its condition is judged.</summary>
    [SitrepUnit(Units.Seconds)]
    public double AfterSeconds { get; set; }

    /// <summary>What the craft does when the step ends, empty for a step that only moves the plan on.</summary>
    public List<ScetAlarmAction> OnFire { get; set; } = new();

    /// <summary>See <see cref="ScetAlarm.StopsWarp"/>. A step whose alarm stops the warp is never copied into the game's alarm clock.</summary>
    [SitrepUnit(Units.Flag)]
    public bool StopsWarp { get; set; }

    /// <summary>
    /// The universal time the step already ended at, as the client recorded its
    /// fire, or null for a step that has not. A step that has ended is not armed
    /// again, and the step after it is active from this instant.
    /// </summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? EndedAtUt { get; set; }
}

/// <summary>
/// Send a plan to the craft, whole: the alarms that end each of its steps, in
/// order, which the craft then works through on its own clock.
///
/// <para>Rides the signal delay, and is withheld while the craft is out of
/// contact: the plan changes what the craft will do, so it reaches the craft
/// when a signal sent now would. On arrival it replaces the plan the craft held
/// whole. A step that has ended aboard stays ended and is never fired again,
/// the step that was active keeps the instant it became active, and every
/// alarm of the earlier plan that the new one does not list is removed. An
/// upload with no steps takes the plan off the craft. An upload of a revision
/// lower than the last one the craft took is ignored, whichever plan either
/// was of.</para>
/// </summary>
/// <category>Command arguments</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepCommand("alarm.scet.plan.upload")]
public class PlanUploadArgs
{
    /// <summary>See <see cref="ScetAlarmArmArgs.Save"/>.</summary>
    [SitrepUnit(Units.Id)]
    public string Save { get; set; } = "";

    /// <summary>The craft the plan is for, as <c>"vessel:&lt;guid&gt;"</c>. Every step is judged at this craft's own vantage and acts on it.</summary>
    [SitrepUnit(Units.Id)]
    public string Vessel { get; set; } = "";

    /// <summary>The plan's id.</summary>
    [SitrepUnit(Units.Id)]
    public string Plan { get; set; } = "";

    /// <summary>Counts up with each upload to this craft, across every plan sent to it.</summary>
    [SitrepUnit(Units.Count)]
    public int Revision { get; set; }

    /// <summary>The steps, in the order the craft works through them.</summary>
    public List<PlanUploadStep> Steps { get; set; } = new();
}
