using System;
using System.Text.RegularExpressions;
using Gonogo.KSP.Gates;
using KSP.Localization;

namespace Gonogo.KSP
{
    /// <summary>
    /// What the game calls one of its own enum members, craft or launch sites,
    /// for the words an operator reads.
    ///
    /// <para>Nothing here composes English. Many of KSP's state enums carry
    /// <c>[Description("#autoLOC_...")]</c> and KSP's own <c>Localizer</c> resolves
    /// them, so a refusal quotes the game in the player's language instead of
    /// this mod keeping a table of KSP's vocabulary that goes stale on every
    /// update and is wrong everywhere but English.</para>
    ///
    /// <para><b>The enum half is meant for KSP's enums.</b> A <c>Sitrep.Contract</c> enum gains
    /// nothing here: its members carry no <c>[Description]</c>, its name is
    /// already ours to write, and this would only lower-case it.</para>
    /// </summary>
    internal static class GameWords
    {
        /// <summary>
        /// A state enum member as the game writes it: <c>Assigned</c>,
        /// <c>Offered</c>, <c>NOT_WHILE_THROTTLED_UP</c>.
        ///
        /// <para><c>displayDescription()</c> is KSP's <c>Description()</c> put
        /// through <c>Localizer</c>. A member with no <c>[Description]</c> falls
        /// back to its own name, which is still the game's word for it. A
        /// Localizer that is not up returns an empty string rather than throwing,
        /// which is why empty is treated as absent here: an empty clause on a
        /// refusal reads as a sentence that came back blank.</para>
        /// </summary>
        public static string Of(Enum member)
        {
            if (member == null) return "";
            var name = member.ToString();
            try
            {
                var described = member.displayDescription();
                return string.IsNullOrWhiteSpace(described) ? name : described;
            }
            catch (Exception)
            {
                // Losing the description loses part of a sentence. Losing the
                // refusal it was decorating would be the real damage.
                return name;
            }
        }

        /// <summary>
        /// The same word, as a clause an operator reads:
        /// <c>NOT_WHILE_THROTTLED_UP</c> becomes <c>not while throttled up</c>.
        ///
        /// <para>Some of KSP's most useful refusal enums carry no
        /// <c>[Description]</c> at all. <c>ClearToSaveStatus</c> is the one that
        /// matters here: its five reachable arms are the reason a recovery is
        /// refused, and their sentences live only in the localisation table under opaque
        /// <c>#autoLOC_</c> numbers the enum does not reference. Formatting one of
        /// those numbers by hand would put a confidently wrong sentence in front
        /// of an operator the first time KSP renumbers them.</para>
        ///
        /// <para>So the member name is the source, mechanically de-underscored
        /// and lower-cased. That is a rendering of the game's own token, not a
        /// table of our own words for its states.</para>
        /// </summary>
        /// <summary>
        /// What an operator is told when the flight cannot be saved. Deliberately
        /// says nothing about why: saving is instant at every centre, and the reason
        /// would say what the craft is doing before its signal arrives.
        /// </summary>
        public const string CantSaveNow = "Can't save right now";

        /// <summary>The refusal for recovering a vessel that is not landed, splashed or on the pad.</summary>
        public const string NotRecoverable = "Only a landed or splashed vessel can be recovered";

        public static string Phrase(Enum member)
        {
            if (member == null) return "";
            var word = Of(member);
            if (string.IsNullOrEmpty(word)) return "";
            // A description came back if it differs from the member name; leave
            // that alone, it is already prose and already localised.
            if (word != member.ToString()) return word;
            return word.Replace('_', ' ').ToLowerInvariant();
        }

        /// <summary>
        /// One of KSP's own refusal sentences by its localisation key, or
        /// <paramref name="fallback"/> when the Localizer had nothing for it.
        ///
        /// <para>Naming an <c>#autoLOC_</c> number by hand is the risk
        /// <see cref="Phrase"/>'s own comment names: KSP renumbers them, and a
        /// key that no longer resolves comes back as the key itself, which in
        /// front of an operator is worse than a plain sentence. So the result is
        /// checked, and the fallback is what a caller supplies for the case the
        /// check catches. Use this only where the sentence exists nowhere but
        /// the table (a <c>void</c> method that posts a
        /// <c>ScreenMessage</c>), never where the game hands one back.</para>
        /// </summary>
        public static string Sentence(string key, string fallback, params object[] args)
        {
            try
            {
                return Resolved(
                    args == null || args.Length == 0 ? Localizer.Format(key) : Localizer.Format(key, args),
                    fallback);
            }
            catch (Exception)
            {
                return fallback;
            }
        }

        /// <summary>
        /// A name the game stores as either a localisation tag or plain text, as
        /// the player sees it in game. A stock craft is named
        /// <c>#autoLOC_8006417</c> in its save and a player's own craft by what
        /// they typed; <c>Localizer.Format</c> resolves the first and passes the
        /// second through, which is all <c>Vessel.GetDisplayName</c> does.
        ///
        /// <para>Checked the same way as <see cref="Sentence"/>, because the
        /// Localizer fails silently in both directions: empty when it is not up,
        /// the tag itself when its table has no entry. Either way the answer is
        /// <paramref name="fallback"/>.</para>
        /// </summary>
        public static string Name(string stored, string fallback)
        {
            try
            {
                return Resolved(Localizer.Format(stored), fallback);
            }
            catch (Exception)
            {
                return fallback;
            }
        }

        /// <summary>
        /// Any string the game stores for display, as the player reads it: a
        /// localisation tag resolved, and the grammatical-gender marker the
        /// game appends to a name (<c>Kerbin^N</c>) removed. A tag the table
        /// cannot resolve reads as empty, never as the tag itself.
        /// </summary>
        public static string Text(string? stored)
        {
            if (string.IsNullOrEmpty(stored))
            {
                return "";
            }
            var fallback = stored!.IndexOf("#autoLOC", StringComparison.OrdinalIgnoreCase) >= 0 ? "" : stored;
            var resolved = Name(stored, fallback);
            var marker = resolved.LastIndexOf('^');
            return marker < 0 ? resolved : resolved.Substring(0, marker);
        }

        /// <summary>
        /// A craft's name as the player sees it in game, for anything that names
        /// it to an operator. A craft with no name at all is <c>Vessel</c>.
        /// </summary>
        public static string VesselName(Vessel vessel) => VesselName(vessel.vesselName);

        /// <summary>
        /// The same, for a stored craft name read off a <c>ProtoVessel</c> or an
        /// event that carries only the string.
        /// </summary>
        public static string VesselName(string? stored) =>
            string.IsNullOrEmpty(stored) ? "Vessel" : Name(stored!, stored!);

        /// <summary>
        /// A saved craft's name as the player sees it in the editor: a stock
        /// craft is stored under a localisation tag, a player's own craft under
        /// what they typed. <paramref name="fallback"/> (the craft file's name)
        /// when the file holds no name or a tag the table cannot resolve.
        /// </summary>
        public static string CraftName(string? stored, string fallback)
        {
            var text = Text(stored);
            return text.Length == 0 ? fallback : text;
        }

        /// <summary>
        /// A launch site as the player sees it in game, by the id a launch names
        /// it with, or the id itself when the game has no readable name for it.
        ///
        /// <para>The KSC pad and runway are asked by their facility, because
        /// <c>PSystemSetup.GetLaunchSiteDisplayName</c> answers those from the
        /// facility's own display-name field, which holds the bare id: it returns
        /// <c>LaunchPad</c>, never the label. The game's own label for a
        /// facility is <c>ScenarioUpgradeableFacilities.GetFacilityName</c>, the
        /// one its space-centre screens show. Every other site is asked through
        /// <c>GetLaunchSiteDisplayName</c>, which resolves a <c>LaunchSite</c>'s
        /// name properly.</para>
        /// </summary>
        public static string LaunchSiteName(string siteId)
        {
            try
            {
                return Resolved(
                    FacilityGateHelp.TryParseFacility(siteId, out var facility)
                        ? FacilityGateHelp.DisplayName(facility)
                        : PSystemSetup.Instance?.GetLaunchSiteDisplayName(siteId),
                    siteId);
            }
            catch (Exception)
            {
                return siteId;
            }
        }

        /// <summary>
        /// A part's display title with Unity rich text taken out, as the player
        /// reads it in game. A span coloured fully transparent
        /// (<c>&lt;color=#RRGGBB00&gt;</c>) is dropped with its text, since the
        /// game draws nothing there; every other tag is removed and its text
        /// kept. Some part packs title their parts like
        /// <c>&lt;size=1&gt;&lt;color=#00000000&gt;19&lt;/color&gt;&lt;/size&gt;Gravity Ring</c>,
        /// which reads <c>Gravity Ring</c>.
        /// </summary>
        public static string PartTitle(string title)
        {
            if (string.IsNullOrEmpty(title) || title.IndexOf('<') < 0) return title;
            var visible = TransparentSpan.Replace(title, "");
            return RichTextTag.Replace(visible, "").Trim();
        }

        /// <summary>
        /// The same, for a part's <c>AvailablePart</c>: <c>null</c> when there
        /// is no part info or it has no title.
        /// </summary>
        public static string? PartTitle(AvailablePart? info) =>
            info?.title == null ? null : PartTitle(info.title);

        private static readonly Regex TransparentSpan = new Regex(
            @"<color=#(?:[0-9a-f]{6}00|[0-9a-f]{3}0)>.*?</color>",
            RegexOptions.IgnoreCase | RegexOptions.Singleline | RegexOptions.CultureInvariant);

        private static readonly Regex RichTextTag = new Regex(
            @"</?(?:b|i|u|s|size|color|material|quad|font|align|alpha|mark|sub|sup|sprite|link|nobr|noparse|lowercase|uppercase|smallcaps|indent|line-height|line-indent|margin|mspace|cspace|pos|rotate|space|voffset|width|style|gradient)(?:[=\s][^<>]*)?/?>",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        /// <summary>
        /// A string KSP has already put through <c>Localizer</c>, or
        /// <paramref name="fallback"/> when that produced nothing a player could
        /// read: blank, or a tag that did not resolve.
        /// </summary>
        public static string Resolved(string? formatted, string fallback) =>
            string.IsNullOrWhiteSpace(formatted) ||
            formatted!.IndexOf("#autoLOC", StringComparison.OrdinalIgnoreCase) >= 0
                ? fallback
                : formatted;
    }
}
