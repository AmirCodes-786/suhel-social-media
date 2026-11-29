import React, { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Heart, MessageCircle, Bookmark, Share2, CornerDownRight, Send, Trash2, MoreHorizontal, Copy, Check, X, Link2, Maximize2 } from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'
import { useAuth } from '../context/AuthContext'
import { postsService, commentsService } from '../supabaseService'
import VibeVideoPlayer from './VibeVideoPlayer'
import MediaViewerModal from './MediaViewerModal'
import { cacheHelpers } from '../context/QueryProvider'
import { getOptimizedProfilePic, getOptimizedFeedImage, getOptimizedLightboxImage, getOptimizedFeedVideo } from '../utils/cloudinary'
import { prefetchRoute } from '../utils/routeLoader'

const PostCard = ({ post, onLikeUpdate, onSaveUpdate, onDeletePost }) => {
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const currentUserId = user?.id || user?._id

  const [isMediaViewerOpen, setIsMediaViewerOpen] = useState(false)
  const [showComments, setShowComments] = useState(false)
  const [newComment, setNewComment] = useState('')
  const [replyingTo, setReplyingTo] = useState(null)
  const [doubleTapHeart, setDoubleTapHeart] = useState(false)
  const [lastTap, setLastTap] = useState(0)
  const [showSharePopup, setShowSharePopup] = useState(false)
  const [linkCopied, setLinkCopied] = useState(false)
  const [showMenu, setShowMenu] = useState(false)
  const [isLiking, setIsLiking] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isCommenting, setIsCommenting] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [commentsCount, setCommentsCount] = useState(post.comments_count || 0)

  useEffect(() => {
    setCommentsCount(post.comments_count || 0)
  }, [post.comments_count])

  const isOwnPost = currentUserId === post.author || currentUserId === post.author_detail?.id

  // Cached comments via TanStack Query
  const { data: comments = [] } = useQuery({
    queryKey: ['comments', post.id, currentUserId],
    queryFn: () => commentsService.getComments(post.id),
    enabled: Boolean(showComments && currentUserId && post.id),
    staleTime: 30 * 1000,
  })

  // Handle double-tap to like (Instagram style)
  const handleDoubleTap = () => {
    const now = Date.now()
    const DOUBLE_PRESS_DELAY = 300
    if (now - lastTap < DOUBLE_PRESS_DELAY) {
      if (!post.is_liked) {
        handleLike()
      }
      setDoubleTapHeart(true)
      setTimeout(() => setDoubleTapHeart(false), 800)
    } else {
      setLastTap(now)
    }
  }

  const handleLike = async () => {
    if (isLiking || !currentUserId) return
    setIsLiking(true)

    const wasLiked = Boolean(post.is_liked)
    const oldCount = post.likes_count || 0
    const newLiked = !wasLiked
    const newCount = Math.max(0, newLiked ? oldCount + 1 : oldCount - 1)

    // Optimistic update across Feed, Explore, Profile, Saved, PostDetail
    cacheHelpers.syncPostAcrossCaches(currentUserId, post.id, (p) => ({
      ...p,
      is_liked: newLiked,
      likes_count: newCount,
    }))

    if (onLikeUpdate) {
      onLikeUpdate(post.id, newLiked, newCount)
    }

    try {
      const result = await postsService.toggleLike(post.id, currentUserId)
      cacheHelpers.syncPostAcrossCaches(currentUserId, post.id, (p) => ({
        ...p,
        is_liked: result.is_liked,
        likes_count: result.likes_count,
      }))
      if (onLikeUpdate) {
        onLikeUpdate(post.id, result.is_liked, result.likes_count)
      }
    } catch (error) {
      console.error('Error liking post:', error)
      cacheHelpers.syncPostAcrossCaches(currentUserId, post.id, (p) => ({
        ...p,
        is_liked: wasLiked,
        likes_count: oldCount,
      }))
      if (onLikeUpdate) {
        onLikeUpdate(post.id, wasLiked, oldCount)
      }
    } finally {
      setIsLiking(false)
    }
  }

  const handleSave = async () => {
    if (isSaving || !currentUserId) return
    setIsSaving(true)

    const wasSaved = Boolean(post.is_saved)
    const newSaved = !wasSaved

    // Optimistic update across all caches
    cacheHelpers.syncPostAcrossCaches(currentUserId, post.id, (p) => ({
      ...p,
      is_saved: newSaved,
    }))
    if (onSaveUpdate) {
      onSaveUpdate(post.id, newSaved)
    }

    try {
      const result = await postsService.toggleSave(post.id, currentUserId)
      cacheHelpers.syncPostAcrossCaches(currentUserId, post.id, (p) => ({
        ...p,
        is_saved: result.is_saved,
      }))
      if (onSaveUpdate) {
        onSaveUpdate(post.id, result.is_saved)
      }
      queryClient.invalidateQueries({ queryKey: ['saved-posts', currentUserId] })
    } catch (error) {
      console.error('Error saving post:', error)
      cacheHelpers.syncPostAcrossCaches(currentUserId, post.id, (p) => ({
        ...p,
        is_saved: wasSaved,
      }))
      if (onSaveUpdate) {
        onSaveUpdate(post.id, wasSaved)
      }
    } finally {
      setIsSaving(false)
    }
  }

  const toggleComments = () => {
    setShowComments((prev) => !prev)
  }

  const handleCommentSubmit = async (e) => {
    e.preventDefault()
    const trimmed = newComment.trim()
    if (!trimmed || isCommenting || !currentUserId) return

    setIsCommenting(true)
    const parentId = replyingTo?.id || null
    const tempId = `temp-${Date.now()}`
    const optimisticComment = {
      id: tempId,
      post: post.id,
      author: currentUserId,
      author_detail: user,
      content: trimmed,
      parent: parentId,
      replies: [],
      created_at: new Date().toISOString(),
      isOptimistic: true,
    }

    const prevComments = queryClient.getQueryData(['comments', post.id, currentUserId])
    const prevCount = commentsCount

    // Optimistically insert comment/reply & increment counter
    queryClient.setQueryData(['comments', post.id, currentUserId], (old) => {
      const list = Array.isArray(old) ? old : []
      if (parentId) {
        return list.map((c) =>
          c.id === parentId
            ? { ...c, replies: [...(c.replies || []), optimisticComment] }
            : c
        )
      }
      return [...list, optimisticComment]
    })

    setCommentsCount((prev) => prev + 1)
    cacheHelpers.syncPostAcrossCaches(currentUserId, post.id, (p) => ({
      ...p,
      comments_count: (p.comments_count || 0) + 1,
    }))
    setNewComment('')
    setReplyingTo(null)

    try {
      const created = await commentsService.addComment(post.id, currentUserId, trimmed, parentId)
      queryClient.setQueryData(['comments', post.id, currentUserId], (old) => {
        if (!Array.isArray(old)) return [created]
        if (parentId) {
          return old.map((c) =>
            c.id === parentId
              ? {
                  ...c,
                  replies: (c.replies || []).map((r) => (r.id === tempId ? created : r)),
                }
              : c
          )
        }
        return old.map((c) => (c.id === tempId ? created : c))
      })
    } catch (error) {
      console.error('Error creating comment:', error)
      // Rollback on failure
      queryClient.setQueryData(['comments', post.id, currentUserId], prevComments || [])
      setCommentsCount(prevCount)
      cacheHelpers.syncPostAcrossCaches(currentUserId, post.id, (p) => ({
        ...p,
        comments_count: prevCount,
      }))
    } finally {
      setIsCommenting(false)
    }
  }

  const handleDeleteComment = async (commentId, parentId = null) => {
    if (!currentUserId || !commentId || commentId.startsWith('temp-')) return
    const prevComments = queryClient.getQueryData(['comments', post.id, currentUserId])
    const prevCount = commentsCount

    let removedCount = 1
    queryClient.setQueryData(['comments', post.id, currentUserId], (old) => {
      if (!Array.isArray(old)) return old
      if (parentId) {
        return old.map((c) =>
          c.id === parentId
            ? { ...c, replies: (c.replies || []).filter((r) => r.id !== commentId) }
            : c
        )
      }
      const target = old.find((c) => c.id === commentId)
      removedCount = 1 + (target?.replies?.length || 0)
      return old.filter((c) => c.id !== commentId)
    })

    const nextCount = Math.max(0, prevCount - removedCount)
    setCommentsCount(nextCount)
    cacheHelpers.syncPostAcrossCaches(currentUserId, post.id, (p) => ({
      ...p,
      comments_count: Math.max(0, (p.comments_count || 0) - removedCount),
    }))

    try {
      const res = await commentsService.deleteComment(post.id, commentId)
      if (typeof res?.comments_count === 'number') {
        setCommentsCount(res.comments_count)
        cacheHelpers.syncPostAcrossCaches(currentUserId, post.id, (p) => ({
          ...p,
          comments_count: res.comments_count,
        }))
      }
    } catch (error) {
      console.error('Error deleting comment:', error)
      queryClient.setQueryData(['comments', post.id, currentUserId], prevComments || [])
      setCommentsCount(prevCount)
      cacheHelpers.syncPostAcrossCaches(currentUserId, post.id, (p) => ({
        ...p,
        comments_count: prevCount,
      }))
    }
  }

  const handleDeletePost = async () => {
    if (isDeleting) return
    setIsDeleting(true)
    try {
      await postsService.deletePost(post.id)
      cacheHelpers.removePostAcrossCaches(currentUserId, post.id)
      if (onDeletePost) {
        onDeletePost(post.id)
      }
    } catch (error) {
      console.error('Error deleting post:', error)
      alert('Failed to delete post.')
    } finally {
      setIsDeleting(false)
      setShowDeleteConfirm(false)
      setShowMenu(false)
    }
  }

  const handleShare = () => {
    setShowSharePopup(true)
    setLinkCopied(false)
  }

  const handleCopyLink = () => {
    const link = `${window.location.origin}/post/${post.id}`
    navigator.clipboard.writeText(link)
    setLinkCopied(true)
    setTimeout(() => {
      setShowSharePopup(false)
      setLinkCopied(false)
    }, 1500)
  }

  // Format timestamp nicely
  const formatTime = (dateString) => {
    const date = new Date(dateString)
    const now = new Date()
    const diffMs = now - date
    const diffSec = Math.floor(diffMs / 1000)
    const diffMin = Math.floor(diffSec / 60)
    const diffHour = Math.floor(diffMin / 60)
    const diffDay = Math.floor(diffHour / 24)

    if (diffSec < 60) return 'Just now'
    if (diffMin < 60) return `${diffMin}m ago`
    if (diffHour < 24) return `${diffHour}h ago`
    if (diffDay < 7) return `${diffDay}d ago`
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  }

  return (
    <motion.div 
      initial={{ opacity: 0, y: 12, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.98 }}
      transition={{ type: 'spring', stiffness: 400, damping: 30 }}
      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 400px' }}
      className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl overflow-hidden shadow-[0_2px_12px_-4px_rgba(0,0,0,0.04)] hover:shadow-[0_8px_24px_-8px_rgba(0,0,0,0.08)] dark:shadow-none transition-all duration-300 mb-6 p-4 text-left font-outfit relative"
    >
      {/* Header (User profile row) */}
      <div className="flex items-center justify-between pb-3.5">
        <Link
          to={`/profile/${post.author_detail?.username}`}
          onMouseEnter={() => prefetchRoute(`/profile/${post.author_detail?.username}`, currentUserId, post.author_detail?.username)}
          onTouchStart={() => prefetchRoute(`/profile/${post.author_detail?.username}`, currentUserId, post.author_detail?.username)}
          className="flex items-center gap-3 group"
        >
          <img
            src={getOptimizedProfilePic(post.author_detail?.profile?.profile_picture || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=150&q=80')}
            alt={post.author_detail?.username}
            loading="lazy"
            decoding="async"
            className="h-10 w-10 rounded-full border border-slate-100 dark:border-slate-800 object-cover group-hover:scale-105 transition-transform"
          />
          <div className="flex flex-col text-left">
            <span className="text-xs font-bold text-slate-800 dark:text-slate-100 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
              {post.author_detail?.first_name ? `${post.author_detail.first_name} ${post.author_detail.last_name || ''}` : post.author_detail?.username}
            </span>
            <span className="text-[10px] text-slate-400 dark:text-slate-500 font-light mt-0.5">
              @{post.author_detail?.username} • {formatTime(post.created_at)}
            </span>
          </div>
        </Link>

        {/* Three dots menu */}
        {isOwnPost && (
          <div className="relative">
            <button
              onClick={() => setShowMenu(!showMenu)}
              className="p-2 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              <MoreHorizontal className="h-4.5 w-4.5" />
            </button>

            <AnimatePresence>
              {showMenu && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.9, y: -4 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.9, y: -4 }}
                  className="absolute right-0 top-10 z-20 w-40 bg-white dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-xl shadow-lg overflow-hidden"
                >
                  <button
                    onClick={() => { setShowMenu(false); setShowDeleteConfirm(true) }}
                    className="w-full flex items-center gap-2.5 px-4 py-3 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete Post
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}
      </div>

      {/* Delete Confirmation Modal */}
      <AnimatePresence>
        {showDeleteConfirm && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-center justify-center p-4"
            onClick={() => setShowDeleteConfirm(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 10 }}
              transition={{ type: 'spring', stiffness: 400, damping: 25 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl w-full max-w-xs overflow-hidden shadow-2xl"
            >
              <div className="p-6 text-center">
                <div className="mx-auto h-12 w-12 rounded-full bg-rose-50 dark:bg-rose-950/40 flex items-center justify-center mb-4">
                  <Trash2 className="h-5 w-5 text-rose-600" />
                </div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 mb-1">Delete Post?</h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">This action cannot be undone. The post will be permanently removed.</p>
              </div>
              <div className="border-t border-slate-100 dark:border-slate-800">
                <button
                  onClick={handleDeletePost}
                  disabled={isDeleting}
                  className="w-full py-3.5 text-xs font-bold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer border-b border-slate-100 dark:border-slate-800"
                >
                  {isDeleting ? 'Deleting...' : 'Delete'}
                </button>
                <button
                  onClick={() => setShowDeleteConfirm(false)}
                  className="w-full py-3.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Post Content */}
      {post.content && (
        <div className="text-xs text-slate-700 dark:text-slate-200 leading-relaxed whitespace-pre-line mb-3 px-0.5">
          {post.content}
        </div>
      )}

      {/* Media Content */}
      {post.media && (
        <div 
          onClick={post.media_type === 'video' ? undefined : handleDoubleTap}
          className="relative rounded-xl overflow-hidden bg-slate-50 dark:bg-slate-950 border border-slate-100/50 dark:border-slate-800/80 flex items-center justify-center cursor-pointer select-none mb-3 max-h-[500px] min-h-[160px] group/media"
        >
          {post.media_type === 'video' ? (
            <VibeVideoPlayer 
              src={getOptimizedFeedVideo(post.media)}
              className="w-full"
              maxHeight="500px"
            />
          ) : (
            <>
              <img 
                src={getOptimizedFeedImage(post.media)} 
                alt="Post media" 
                loading="lazy"
                decoding="async"
                onClick={() => setIsMediaViewerOpen(true)}
                className="max-h-[500px] w-full object-contain cursor-zoom-in"
              />

              {/* Hover Expand Badge */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  setIsMediaViewerOpen(true)
                }}
                aria-label="Expand image"
                title="Expand image"
                className="absolute top-3 right-3 p-2 rounded-full bg-black/60 hover:bg-black/80 text-white/80 hover:text-white backdrop-blur-md opacity-0 group-hover/media:opacity-100 transition-opacity cursor-pointer border border-white/10 z-10"
              >
                <Maximize2 className="h-4 w-4" />
              </button>
            </>
          )}

          {/* Double Tap Heart Animation */}
          <AnimatePresence>
            {doubleTapHeart && (
              <motion.div
                initial={{ opacity: 0, scale: 0.3 }}
                animate={{ opacity: 1, scale: 1.2 }}
                exit={{ opacity: 0, scale: 0.5 }}
                transition={{ duration: 0.3, ease: 'easeOut' }}
                className="absolute inset-0 m-auto flex items-center justify-center pointer-events-none z-30"
              >
                <Heart className="h-24 w-24 fill-rose-500 text-rose-500 drop-shadow-lg" />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      {/* Action Bar */}
      <div className="flex items-center justify-between pt-1 pb-1 px-0.5">
        <div className="flex items-center gap-5">
          <button 
            onClick={handleLike}
            disabled={isLiking}
            className="flex items-center gap-1.5 text-slate-400 dark:text-slate-400 hover:text-rose-500 dark:hover:text-rose-400 transition-colors cursor-pointer disabled:opacity-60"
          >
            <motion.div
              whileTap={{ scale: 1.4 }}
              transition={{ type: 'spring', stiffness: 500, damping: 15 }}
            >
              <Heart className={`h-5 w-5 transition-colors ${post.is_liked ? 'fill-rose-500 text-rose-500' : ''}`} />
            </motion.div>
            <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200">{post.likes_count || 0}</span>
          </button>
          
          <button 
            onClick={toggleComments}
            className="flex items-center gap-1.5 text-slate-400 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors cursor-pointer"
          >
            <MessageCircle className={`h-5 w-5 ${showComments ? 'text-indigo-600 dark:text-indigo-400 fill-indigo-50 dark:fill-indigo-950/40' : ''}`} />
            <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200">{commentsCount}</span>
          </button>

          <button 
            onClick={handleShare}
            className="flex items-center gap-1.5 text-slate-400 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors cursor-pointer"
          >
            <Share2 className="h-5 w-5" />
          </button>
        </div>

        <button 
          onClick={handleSave}
          className="text-slate-400 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors cursor-pointer"
        >
          <Bookmark className={`h-5 w-5 ${post.is_saved ? 'fill-indigo-600 text-indigo-600 dark:fill-indigo-400 dark:text-indigo-400' : ''}`} />
        </button>
      </div>

      {/* Share Link Popup */}
      <AnimatePresence>
        {showSharePopup && (
          <motion.div
            initial={{ opacity: 0, y: 10, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.95 }}
            transition={{ type: 'spring', stiffness: 400, damping: 25 }}
            className="mt-2 mx-0.5 p-3.5 bg-slate-50 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 rounded-2xl flex items-center gap-3"
          >
            <div className="flex-1 flex items-center gap-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 overflow-hidden">
              <Link2 className="h-3.5 w-3.5 text-slate-400 shrink-0" />
              <span className="text-[10px] text-slate-600 dark:text-slate-300 truncate select-all">
                {`${window.location.origin}/post/${post.id}`}
              </span>
            </div>
            <motion.button
              whileTap={{ scale: 0.92 }}
              onClick={handleCopyLink}
              className={`shrink-0 flex items-center gap-1.5 px-4 py-2 rounded-xl text-[11px] font-bold transition-all cursor-pointer ${
                linkCopied 
                  ? 'bg-emerald-500 text-white' 
                  : 'bg-indigo-600 hover:bg-indigo-700 text-white'
              }`}
            >
              {linkCopied ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  Copied!
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy
                </>
              )}
            </motion.button>
            <button
              onClick={() => setShowSharePopup(false)}
              className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Comments Drawer (Expandable) */}
      <AnimatePresence>
        {showComments && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 300, damping: 30 }}
            className="border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/60 -mx-4 -mb-4 mt-4 overflow-hidden"
          >
            {/* Comment List */}
            <div className="max-h-[300px] overflow-y-auto p-4 space-y-4">
              {comments.length === 0 ? (
                <div className="text-center py-6 text-xs text-slate-400 dark:text-slate-500 font-light">
                  No comments yet. Be the first to share your thoughts!
                </div>
              ) : (
                comments.map((comment) => (
                  <div key={comment.id} className="space-y-3">
                    {/* Root Comment */}
                    <div className="flex gap-3 text-left">
                      <img
                        src={getOptimizedProfilePic(comment.author_detail?.profile?.profile_picture || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=150&q=80')}
                        alt={comment.author_detail?.username}
                        className="h-8 w-8 rounded-full border border-slate-100 dark:border-slate-800 object-cover shrink-0"
                      />
                      <div className="flex-1 bg-white dark:bg-slate-800 border border-slate-100 dark:border-slate-700/60 rounded-2xl px-4 py-2.5 shadow-sm">
                        <div className="flex items-center justify-between mb-1">
                          <Link to={`/profile/${comment.author_detail?.username}`} className="text-xs font-bold text-slate-800 dark:text-slate-200 hover:text-indigo-600 dark:hover:text-indigo-400">
                            @{comment.author_detail?.username}
                          </Link>
                          <span className="text-[9px] text-slate-400 dark:text-slate-500 font-light">{formatTime(comment.created_at)}</span>
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-300">{comment.content}</p>
                        <div className="flex items-center gap-3 mt-1.5">
                          <button 
                            onClick={() => setReplyingTo(comment)}
                            className="text-[9px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                          >
                            Reply
                          </button>
                          {(isOwnPost || currentUserId === comment.author || currentUserId === comment.author_detail?.id) && !comment.isOptimistic && (
                            <button
                              onClick={() => handleDeleteComment(comment.id)}
                              className="text-[9px] font-bold text-rose-500 hover:underline cursor-pointer"
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Replies */}
                    {comment.replies && comment.replies.map((reply) => (
                      <div key={reply.id} className="flex gap-3 text-left pl-8">
                        <CornerDownRight className="h-4 w-4 text-slate-300 dark:text-slate-600 mt-1 shrink-0" />
                        <img
                          src={getOptimizedProfilePic(reply.author_detail?.profile?.profile_picture || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=150&q=80')}
                          alt={reply.author_detail?.username}
                          className="h-6 w-6 rounded-full border border-slate-100 dark:border-slate-800 object-cover shrink-0"
                        />
                        <div className="flex-1 bg-white dark:bg-slate-800 border border-slate-100 dark:border-slate-700/60 rounded-2xl px-4 py-2 shadow-sm">
                          <div className="flex items-center justify-between mb-1">
                            <Link to={`/profile/${reply.author_detail?.username}`} className="text-[11px] font-bold text-slate-800 dark:text-slate-200 hover:text-indigo-600 dark:hover:text-indigo-400">
                              @{reply.author_detail?.username}
                            </Link>
                            <span className="text-[8px] text-slate-400 dark:text-slate-500 font-light">{formatTime(reply.created_at)}</span>
                          </div>
                          <p className="text-[11px] text-slate-600 dark:text-slate-300">{reply.content}</p>
                          {(isOwnPost || currentUserId === reply.author || currentUserId === reply.author_detail?.id) && !reply.isOptimistic && (
                            <button
                              onClick={() => handleDeleteComment(reply.id, comment.id)}
                              className="mt-1 text-[9px] font-bold text-rose-500 hover:underline cursor-pointer"
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                ))
              )}
            </div>

            {/* Comment Form */}
            <form onSubmit={handleCommentSubmit} className="p-4 border-t border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 flex gap-3 items-center relative">
              {replyingTo && (
                <div className="absolute bottom-16 left-4 right-4 flex items-center justify-between bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-100 dark:border-indigo-900 px-3 py-1.5 rounded-lg text-[10px] text-indigo-600 dark:text-indigo-400">
                  <span>Replying to @{replyingTo.author_detail?.username}</span>
                  <button type="button" onClick={() => setReplyingTo(null)} className="font-bold hover:underline">Cancel</button>
                </div>
              )}
              <img
                src={getOptimizedProfilePic(user?.profile?.profile_picture || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=150&q=80')}
                alt="Your profile"
                className="h-8 w-8 rounded-full border border-slate-100 dark:border-slate-800 object-cover shrink-0"
              />
              <div className="relative flex-1">
                <input
                  type="text"
                  placeholder={replyingTo ? `Write a reply...` : "Write a comment..."}
                  value={newComment}
                  onChange={(e) => setNewComment(e.target.value)}
                  className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200/50 dark:border-slate-700 rounded-full py-2 pl-4 pr-10 text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:border-indigo-500 placeholder-slate-400 dark:placeholder-slate-500 focus:bg-white dark:focus:bg-slate-850 transition-all"
                />
                <button 
                  type="submit"
                  disabled={!newComment.trim() || isCommenting}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-indigo-600 disabled:opacity-40 disabled:hover:text-slate-400 transition-colors cursor-pointer"
                >
                  <Send className="h-4 w-4" />
                </button>
              </div>
            </form>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Lightbox Photo Viewer Modal */}
      {post.media && post.media_type !== 'video' && (
        <MediaViewerModal
          isOpen={isMediaViewerOpen}
          src={getOptimizedLightboxImage(post.media)}
          alt={post.content || 'Post image'}
          caption={post.content || `@${post.author_detail?.username}'s post`}
          onClose={() => setIsMediaViewerOpen(false)}
        />
      )}
    </motion.div>
  )
}

const areEqual = (prevProps, nextProps) => {
  return (
    prevProps.post?.id === nextProps.post?.id &&
    prevProps.post?.is_liked === nextProps.post?.is_liked &&
    prevProps.post?.likes_count === nextProps.post?.likes_count &&
    prevProps.post?.is_saved === nextProps.post?.is_saved &&
    prevProps.post?.comments_count === nextProps.post?.comments_count &&
    prevProps.post?.content === nextProps.post?.content &&
    prevProps.post?.author_detail?.username === nextProps.post?.author_detail?.username &&
    prevProps.post?.author_detail?.profile?.profile_picture === nextProps.post?.author_detail?.profile?.profile_picture
  )
}

export default React.memo(PostCard, areEqual)
