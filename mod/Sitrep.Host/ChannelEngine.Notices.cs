using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// The notices of refused, failed and unanswered commands, which belong to
    /// the command centre that sent them rather than to one screen.
    /// Courier-thread state throughout.
    /// </summary>
    public sealed partial class ChannelEngine
    {
        /// <summary>How many notices not yet cleared are remembered at most, over every centre.</summary>
        private const int NoticeKeepCount = 128;

        /// <summary>How many of those may be of one command at one centre, so a control refused many times a second leaves room for the rest.</summary>
        private const int NoticeKeepPerCommand = 16;

        /// <summary>How many cleared notices the queue lists at most.</summary>
        private const int ClearedKeepCount = 32;

        private sealed class Notice
        {
            public Notice(ClearedUplink entry, string? sessionId)
            {
                Entry = entry;
                SessionId = sessionId;
            }

            public ClearedUplink Entry { get; }

            /// <summary>The connection that dispatched the command, or null for one the engine dispatched itself.</summary>
            public string? SessionId { get; }
        }

        /*
         * Remembered by count and not by age: a screen keeps its notice until it
         * is cleared, so an operator can clear one long after the queue stopped
         * listing its outcome.
         */
        private readonly List<Notice> _notices = new List<Notice>();

        /// <summary>The notices cleared lately, oldest first, backing <see cref="PendingUplinkQueue.Cleared"/>.</summary>
        private readonly List<Notice> _clearedNotices = new List<Notice>();

        /// <summary>
        /// Remembers that a screen now has a notice of this refused or failed
        /// command, so it can be cleared for the whole centre later.
        /// <paramref name="queueId"/> is the command's queue entry, or null when
        /// it had none.
        /// </summary>
        private void RememberNotice(DispatchCommandJob job, string? queueId)
        {
            if (InternalCommands.Contains(job.Command) || (string.IsNullOrEmpty(job.ClientRequestId) && queueId == null))
            {
                return;
            }
            _notices.Add(new Notice(
                new ClearedUplink
                {
                    Id = queueId ?? "",
                    ClientRequestId = job.ClientRequestId,
                    Command = job.Command,
                    Vantage = job.Vantage,
                },
                job.SessionId));
            if (_notices.Count(n => IsOf(n, job.Command, job.Vantage)) > NoticeKeepPerCommand)
            {
                _notices.RemoveAt(_notices.FindIndex(n => IsOf(n, job.Command, job.Vantage)));
            }
            if (_notices.Count > NoticeKeepCount)
            {
                _notices.RemoveAt(0);
            }
        }

        /// <summary>Clears every notice of <paramref name="command"/> at <paramref name="vantage"/>, for a later send of it that ran.</summary>
        private void ClearNoticesOf(string command, string vantage) =>
            ClearNotices(n => IsOf(n, command, vantage));

        private void ClearNotices(Predicate<Notice> match)
        {
            var cleared = _notices.FindAll(match);
            if (cleared.Count == 0)
            {
                return;
            }
            _notices.RemoveAll(match);
            ListCleared(cleared);
        }

        private void ListCleared(IEnumerable<Notice> cleared)
        {
            _clearedNotices.AddRange(cleared);
            if (_clearedNotices.Count > ClearedKeepCount)
            {
                _clearedNotices.RemoveRange(0, _clearedNotices.Count - ClearedKeepCount);
            }
        }

        private object DismissNotice(UplinkDismissRequest? request, string vantage, string? sessionId)
        {
            if (request == null)
            {
                return CommandResult.Fail(CommandErrorCode.NotFound, "This dismissal could not be read.");
            }
            if (request.ClientRequestId.Length == 0 && request.Id.Length == 0)
            {
                return CommandResult.Fail(CommandErrorCode.NotFound, "This dismissal names no command.");
            }
            bool SameCommand(Notice n) =>
                string.Equals(n.Entry.Command, request.Command, StringComparison.Ordinal)
                && (request.ClientRequestId.Length > 0
                    ? string.Equals(n.Entry.ClientRequestId, request.ClientRequestId, StringComparison.Ordinal)
                    : string.Equals(n.Entry.Id, request.Id, StringComparison.Ordinal));
            bool Ours(Notice n) =>
                string.Equals(n.Entry.Vantage, vantage, StringComparison.Ordinal)
                || (sessionId != null && n.SessionId == sessionId);
            if (_notices.Exists(n => SameCommand(n) && Ours(n)))
            {
                ClearNotices(n => SameCommand(n) && Ours(n));
                return CommandResult.Ok();
            }
            if (_clearedNotices.Exists(n => SameCommand(n) && Ours(n)))
            {
                return CommandResult.Ok();
            }
            if (_notices.Exists(SameCommand) || _clearedNotices.Exists(SameCommand))
            {
                return CommandResult.Fail(CommandErrorCode.NotFound, AnotherCentresNoticeDetail);
            }
            return DismissUnanswered(request, vantage, sessionId);
        }

        private const string AnotherCentresNoticeDetail = "This notice belongs to another command centre.";

        /*
         * A command with no answer has no outcome here: the screens that sent it
         * or saw it on the queue judge it lost by themselves. They all know it by
         * the same id, so the id alone is enough to clear it on all of them.
         */
        private object DismissUnanswered(UplinkDismissRequest request, string vantage, string? sessionId)
        {
            var queued = _pending.Find(p => request.ClientRequestId.Length > 0
                ? string.Equals(p.ClientRequestId, request.ClientRequestId, StringComparison.Ordinal)
                    || p.Members.Contains(request.ClientRequestId)
                : string.Equals(p.Id, request.Id, StringComparison.Ordinal));
            string? dispatcher = null;
            if (queued != null)
            {
                _pendingDispatcher.TryGetValue(queued.Id, out dispatcher);
                if (!string.Equals(queued.Vantage, vantage, StringComparison.Ordinal) && (sessionId == null || dispatcher != sessionId))
                {
                    return CommandResult.Fail(CommandErrorCode.NotFound, AnotherCentresNoticeDetail);
                }
            }
            ListCleared(new[]
            {
                new Notice(
                    new ClearedUplink
                    {
                        Id = queued?.Id ?? request.Id,
                        ClientRequestId = request.ClientRequestId,
                        Command = request.Command,
                        Vantage = queued?.Vantage ?? vantage,
                    },
                    queued != null ? dispatcher : sessionId),
            });
            return CommandResult.Ok();
        }

        /// <summary>
        /// Takes a command off the cleared list as its answer comes home: it was
        /// cleared while it had none, and the answer is news no screen has read.
        /// </summary>
        private void ReopenNotice(DispatchCommandJob job, string? queueId) =>
            _clearedNotices.RemoveAll(n =>
                string.Equals(n.Entry.Command, job.Command, StringComparison.Ordinal)
                && (string.IsNullOrEmpty(job.ClientRequestId)
                    ? queueId != null && string.Equals(n.Entry.Id, queueId, StringComparison.Ordinal)
                    : string.Equals(n.Entry.ClientRequestId, job.ClientRequestId, StringComparison.Ordinal)));

        private List<ClearedUplink> ClearedNotices() => _clearedNotices.Select(n => n.Entry).ToList();

        /// <summary>Whether the session <paramref name="sessionId"/> dispatched the command <paramref name="entry"/> names.</summary>
        private bool ClearedFor(ClearedUplink entry, string? sessionId) =>
            sessionId != null && _clearedNotices.Exists(n => ReferenceEquals(n.Entry, entry) && n.SessionId == sessionId);

        private static bool IsOf(Notice notice, string command, string vantage) =>
            string.Equals(notice.Entry.Command, command, StringComparison.Ordinal)
            && string.Equals(notice.Entry.Vantage, vantage, StringComparison.Ordinal);
    }
}
