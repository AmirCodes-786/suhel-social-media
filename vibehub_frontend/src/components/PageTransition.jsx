import React from 'react'
import { motion } from 'framer-motion'

const pageVariants = {
  initial: {
    opacity: 0.92,
  },
  in: {
    opacity: 1,
  },
  out: {
    opacity: 0.92,
  }
}

const pageTransition = {
  duration: 0.12,
  ease: 'easeOut'
}

const PageTransition = ({ children, className = '' }) => {
  return (
    <motion.div
      initial="initial"
      animate="in"
      exit="out"
      variants={pageVariants}
      transition={pageTransition}
      className={`w-full h-full ${className}`}
    >
      {children}
    </motion.div>
  )
}

export default PageTransition
